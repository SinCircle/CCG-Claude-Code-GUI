import { eventTime } from './time'
import { agentEventParent } from '../agents'
import { taskNotice, toolReceipt } from '../taskState'
import { timedTool } from '../taskTime'
import { isThought, isToolResult, isToolUse, mainTurnEvent, StreamProgress } from '../streamProgress'
import type { CommandTarget } from '../jobs'
import { destination, StreamPath, writeTool } from './streamPath'
import { imageUrl, promptBlocks } from '../inlineImages'
import { imagePaths, restoredImageNames } from '../imageNames'
import { commandText, internalPrompt, isInterruptMarker, readSubtaskNote } from '../claude'
import { failureDetail, turnFailed } from '../turnFailure'
import { isContinuation } from '../turnContinuation'
import { TurnTimeline, type TimelineRow } from './turns'

// The CLI emits partial blocks, a canonical message for each completed block,
// and a final result. History files usually contain only the canonical blocks.
export type Lang = 'zh' | 'en'
export type TextRow = {
  key: number
  kind: 'assistant' | 'user' | 'notice'
  text: string
  images?: string[]
  imageNames?: (string | undefined)[]
  imagePaths?: (string | undefined)[]
  error?: boolean
  failure?: string
  endTurn?: boolean
  interrupted?: boolean
  resumedAt?: number
  manualCompact?: boolean
  subtask?: { id?: string; status: 'completed' | 'failed' | 'stopped'; output?: string }
  uuid?: string
  steer?: boolean
  timestamp?: number
  through?: number
}
export type Action = {
  name: string
  toolUseId?: string
  input?: unknown
  partial?: string
  writeTail?: { lines: string[]; dropped: number }
  output?: unknown
  summary?: string
  progress?: string
  toolStarted?: number
  // An explicit decision takes precedence over CLI times that can include the approval wait.
  toolApproved?: boolean
  error?: boolean
  done?: boolean
  depth: number
  role: 'tool' | 'agentText' | 'thought' | 'activity'
  duration?: number
}
export type Group = {
  key: number
  kind: 'group'
  actions: Action[]
  batchSummary?: string
  toolsStarted?: number
  lastResult?: number
  ended?: boolean
  timestamp?: number
  through?: number
}
export type Row = (Group | TextRow) & {
  pending?: 'continuation' | 'monitor' | 'tool'
  completion?: { duration?: number }
}
export function liveGroupFor(rows: TimelineRow[], busy: boolean): Group | undefined {
  if (!busy) return
  let i = rows.length - 1
  // A local steer can arrive before the current tool returns.
  while (i >= 0) {
    const row = rows[i]
    if (row.kind === 'group') {
      if (row.ended) return
      if (i === rows.length - 1 || row.actions.some((a) => !a.done && a.role === 'tool')) return row
      return
    }
    if (row.kind !== 'user' || !row.steer) return
    i--
  }
}
type Ref = { row: number; action?: number }
const previewLimit = 131072
type Block = {
  type: string
  ref?: Ref
  text?: string
  finalized?: boolean
  path?: StreamPath
}
type Stream = { id?: string; blocks: Map<number, Block> }

// The stop reason can arrive on the canonical assistant message or on a
// separate stream frame. A worker observed during the reply still owns it.
function markReply(row: Row, event: any) {
  if (row.kind !== 'assistant') return
  const reason = event?.message?.stop_reason ?? event?.event?.delta?.stop_reason
  if (event?.ccgPendingWork && row.pending !== 'continuation') row.pending = event.ccgPendingWork
  if (reason === 'tool_use') row.pending ??= 'tool'
  if (reason === 'end_turn') row.endTurn = true
}

function receiptTaskId(event: any, block: any): string | undefined {
  const receipt = toolReceipt(event, block)
  return receipt?.taskId || receipt?.backgroundTaskId
}

export function toolRunning(item?: Action) {
  return item?.role === 'tool' && !item.done && !item.error && item.toolApproved !== false
}

function canTime(item: Action) {
  return toolRunning(item) && timedTool(item.name)
}

// Generic parameters (e.g. MCP tools) need to remain readable at approval time.
// Keep the original keys and literal strings, including source code and commands.
export function formatValue(value: unknown, lang: Lang): string {
  if (value == null) return '—'
  if (typeof value === 'boolean') return lang === 'zh' ? (value ? '是' : '否') : value ? 'Yes' : 'No'
  if (typeof value !== 'object') return String(value)
  const list = Array.isArray(value)
  return (
    Object.entries(value)
      .map(([key, child]) => {
        const text = formatValue(child, lang).replaceAll('\n', '\n  ')
        if (list) return '• ' + text
        return key + (child && typeof child === 'object' ? '\n  ' : '  ') + text
      })
      .join('\n') || '—'
  )
}

export function printable(value: unknown): string {
  return value == null ? '' : formatValue(value, 'en')
}

export function outputText(value: unknown, lang: Lang, error = false, imageFallback = false): string {
  const blocks = Array.isArray(value) ? value : [value]
  const text = blocks
    .map((v) => {
      if (v == null) return ''
      if (v.type === 'text' && typeof v.text === 'string') return v.text
      if (v.type === 'image')
        return imageFallback || imageUrl(v) ? '' : lang === 'zh' ? '图片无法预览' : 'Image unavailable'
      if (v.type === 'document') return v.title || (lang === 'zh' ? '文档' : 'Document')
      if (v.type === 'tool_reference') return v.tool_name
      return formatValue(v, lang)
    })
    .filter(Boolean)
    .join('\n')
  if (!error) return text
  const message = text.replace(/^\s*<tool_use_error>([\s\S]*?)<\/tool_use_error>\s*$/, '$1').trim()
  if (/^failed[.!]?$/i.test(message)) return ''
  if (/^The user doesn't want to proceed with this tool use\./.test(message)) {
    const reason = message.match(/(?:user (?:said|provided|told you)|reason)\s*:\s*([\s\S]+)$/i)
    return (
      (lang === 'zh' ? '用户未授权此操作' : 'Permission declined') + (reason ? '\n' + reason[1] : '')
    )
  }
  return message
}

export function outputImages(value: unknown): string[] {
  const blocks = Array.isArray(value) ? value : [value]
  return blocks.flatMap((b) => (b?.type === 'image' && imageUrl(b)) || [])
}

// Copy-on-write at the event batch boundary. A streaming update only invalidates
// rows that changed, even when a result arrives after its group has collapsed.
export class Feed {
  constructor(private readonly standaloneAgent = false) {}
  agentProgress?: StreamProgress
  goal = ''
  private rows: Row[] = []
  // A manual child can finish between any two parent tokens. Until the next
  // real prompt, render its result independently of the parent's live tail.
  subtaskResults: TextRow[] = []
  private keys = 0
  private touched = new Set<number>()
  private count = 0
  private source: readonly unknown[] = []
  private first: unknown
  private last: unknown
  private seen = new Set<string>()
  private prompts = new Map<string, number>()
  private calls = new Map<string, Ref>()
  private childIds = new Set<string>()
  private streams = new Map<string, Stream>()
  private lastReply = ''
  private turnEnded = false
  private timestamp?: number
  private timeline = new TurnTimeline()
  private changed = 0

  update(events: readonly any[]): Row[] {
    this.read(events)
    return this.rows.slice()
  }

  display(events: readonly any[], busy: boolean): TimelineRow[] {
    // Standalone logs are already scoped to one agent. Never drive their
    // status with the parent session's activity or replay finished logs.
    if (this.standaloneAgent && busy && !this.agentProgress)
      this.agentProgress = new StreamProgress('agent')
    this.read(events)
    const rows = this.timeline.update(this.rows, this.changed, busy, this.standaloneAgent)
    this.changed = this.rows.length
    return rows
  }

  // Both the temporary live group and the finished process share the source
  // actions. Resolve only running jobs, without walking archived tool lists.
  commandLinks(commands: readonly CommandTarget[]) {
    const targets = new Map<Action, CommandTarget>()
    for (const command of commands) {
      const ref = this.calls.get(command.toolUseId || '') ?? this.calls.get(command.id)
      if (!ref) continue
      const action = this.action(ref)
      if (action) targets.set(action, command)
    }
    return targets
  }

  private read(events: readonly any[]) {
    this.touched.clear()
    if (
      this.count &&
      (events.length < this.count || events[0] !== this.first || events[this.count - 1] !== this.last)
    ) {
      const previous = this.rows
      const limit = Math.min(events.length, this.count)
      this.rows = []
      this.subtaskResults = []
      this.changed = 0
      this.count = 0
      this.seen.clear()
      this.prompts.clear()
      this.calls.clear()
      this.childIds.clear()
      this.streams.clear()
      this.lastReply = ''
      this.goal = ''
      this.turnEnded = false
      // A rewind can undo late updates to earlier tools. Replay the shared
      // events to rebuild their state, but keep their DOM and disclosures.
      if (events !== this.source) {
        while (this.count < limit && events[this.count] === this.source[this.count]) {
          this.accept(events[this.count++])
        }
        for (let i = 0; i < this.rows.length; i++) this.rows[i].key = previous[i].key
      }
    }
    for (; this.count < events.length; this.count++) this.accept(events[this.count])
    this.source = events
    this.first = events[0]
    this.last = events[events.length - 1]
  }

  private text(
    kind: TextRow['kind'],
    text: string,
    images?: string[],
    error = false,
    steer = false,
  ): Ref {
    if (kind === 'user' && !steer && this.subtaskResults.length) {
      this.rows.push(...this.subtaskResults)
      this.subtaskResults = []
    }
    const timestamp = kind === 'notice' ? undefined : this.timestamp
    this.rows.push({ kind, text, images, key: ++this.keys, error, steer, timestamp })
    if (kind === 'user') {
      if (!steer) this.lastReply = ''
      this.turnEnded = false
    } else if (kind === 'assistant') this.lastReply = text
    return { row: this.rows.length - 1 }
  }

  // One stop can surface in the CLI transcript, the live client and a final
  // result. A synthetic prompt must never turn into a second user bubble.
  private interrupted(uuid?: string, text = 'Interrupted') {
    const previous = this.rows.at(-1)
    if (!(previous?.kind === 'notice' && previous.interrupted)) {
      this.rows.push({
        kind: 'notice',
        key: ++this.keys,
        text,
        interrupted: true,
        uuid,
        through: this.timestamp,
      })
    }
    this.turnEnded = true
    this.streams.clear()
  }

  // The API error, the closing result and sometimes the last streamed
  // block describe the same failure. Keep one stable, non-folding row.
  private failure(event: any) {
    const i = this.rows.length - 1
    const last = this.rows[i]
    const text = failureDetail(event)
    if (last?.kind === 'notice' && last.interrupted && event.type === 'result') return
    const receipt = last?.kind === 'notice' && last.failure && event.type !== 'assistant'
    const echo = last?.kind === 'assistant' && !!text && failureDetail({ result: last.text }) === text
    const row: TextRow = {
      kind: 'notice',
      key: receipt || echo ? last.key : ++this.keys,
      text,
      error: true,
      failure: event.subtype || event.type,
      through: this.timestamp,
    }
    if (receipt || echo) {
      if (receipt && last.text) {
        if (!text || last.text.includes(text) || text === event.ccgRetryCause) row.text = last.text
        else if (!text.includes(last.text)) row.text = last.text + '\n' + text
      }
      this.rows[i] = row
      this.changed = Math.min(this.changed, i)
    } else this.rows.push(row)
    this.turnEnded = true
    this.streams.clear()
  }

  private action(ref?: Ref): Action | undefined {
    if (!ref || ref.action == null) return
    return (this.rows[ref.row] as Group).actions[ref.action]
  }

  private group(i: number, recordTime = true): Group {
    const old = this.rows[i] as Group
    if (!this.touched.has(i)) {
      this.changed = Math.min(this.changed, i)
      this.touched.add(i)
      this.rows[i] = { ...old, actions: old.actions.slice() }
    }
    const group = this.rows[i] as Group
    // A steer can land before the active tool finishes. Only a later reply
    // or new turn cuts off updates to this fold's activity time.
    if (recordTime && this.timestamp != null) {
      for (let j = i + 1; j < this.rows.length; j++) {
        const next = this.rows[j]
        if (next.kind !== 'user' || !next.steer) return group
      }
      group.timestamp ??= this.timestamp
      group.through = Math.max(group.through ?? group.timestamp, this.timestamp)
    }
    return group
  }

  private patch(ref: Ref, patch: Partial<Action>) {
    if (ref.action == null) return
    const group = this.group(ref.row)
    const actions = group.actions
    // Parallel calls can return in a different order from their starts.
    if (patch.done && !actions[ref.action].done && actions[ref.action].role === 'tool')
      group.lastResult = ref.action
    actions[ref.action] = { ...actions[ref.action], ...patch }
  }

  private add(parent: string, action: Omit<Action, 'depth'>): Ref {
    const upstream = this.calls.get(parent)
    let row = upstream?.row ?? this.rows.length - 1
    if (!upstream && (this.rows[row]?.kind !== 'group' || this.turnEnded)) {
      row = this.rows.push({ key: ++this.keys, kind: 'group', actions: [] }) - 1
      this.touched.add(row)
    }
    this.turnEnded = false
    const depth = parent ? (this.action(upstream)?.depth ?? 0) + 1 : 0
    const group = this.group(row)
    if (action.role === 'tool') group.batchSummary = undefined
    const idx = group.actions.push({ ...action, depth }) - 1
    return { row, action: idx }
  }

  private prose(parent: string, text: string, ref?: Ref, event?: any): Ref | undefined {
    if (!text.trim()) return ref
    const error = !!event?.isApiErrorMessage || !!event?.error
    if (!ref) {
      if (parent) return this.add(parent, { role: 'agentText', name: 'Agent', output: text, done: true })
      const created = this.text('assistant', text, undefined, error)
      const row = this.rows[created.row]
      row.timestamp ??= event?.ccgReceivedAt
      markReply(row, event)
      return created
    }
    if (ref.action != null) this.patch(ref, { output: text })
    else {
      const prior = this.rows[ref.row] as TextRow
      this.changed = Math.min(this.changed, ref.row)
      this.rows[ref.row] = {
        ...prior,
        text,
        error,
        timestamp: prior.timestamp ?? this.timestamp,
        through: this.timestamp ?? prior.through,
      }
      markReply(this.rows[ref.row], event)
      this.lastReply = text
    }
    return ref
  }

  // An opening block can spend many seconds streaming arguments. Start only
  // once the call is complete, and keep the same origin on its canonical echo.
  private startTool(ref: Ref, event: any) {
    const item = this.action(ref)
    if (!item || item.toolStarted != null || !canTime(item)) return
    const started =
      this.timestamp ?? eventTime(event.timestamp ?? event.written_at) ?? event.ccgReceivedAt
    if (Number.isFinite(started)) this.patch(ref, { toolStarted: started })
  }

  private tool(parent: string, b: any, event: any): Ref {
    const existing = this.calls.get(b.id)
    if (existing) {
      const name = b.name || b.type
      let input = b.input
      // Some final blocks only supply the body. A complete CLI path takes precedence.
      if ((writeTool(name) || name === 'Read') && !destination(input)) {
        const known = destination(this.action(existing)?.input)
        if (known) input = { ...input, [known.key]: known.path }
      }
      this.patch(existing, { input, partial: undefined, writeTail: undefined, name })
      return existing
    }
    const ref = this.add(parent, {
      role: 'tool',
      name: b.name || b.type,
      input: b.input,
      toolUseId: b.id,
    })
    // A preceding thought may share the fold. The group's own clock starts
    // at its first tool block, before arguments finish or parallel calls arrive.
    const started = this.timestamp ?? event.ccgReceivedAt
    if (!parent && Number.isFinite(started)) this.group(ref.row).toolsStarted ??= started
    if (b.id) this.calls.set(b.id, ref)
    return ref
  }

  // A task can be announced with both IDs, then finish with only its task ID.
  private childTask(call?: string, task?: string) {
    // A main TaskOutput or TaskStop can reference a child's task.
    if (call && this.calls.has(call)) return false
    if (task && this.childIds.has(task)) return true
    if (!call || !this.childIds.has(call)) return false
    if (task) this.childIds.add(task)
    return true
  }

  private result(parent: string, b: any, event: any) {
    const id = b.tool_use_id
    const task = receiptTaskId(event, b)
    if (this.childTask(id, task)) return
    const ref = this.calls.get(id) ?? this.add(parent, { name: b.name || 'Tool', role: 'tool' })
    if (id) this.calls.set(id, ref)
    if (task && !this.calls.has(task)) this.calls.set(task, ref)
    this.patch(ref, {
      output: b.content,
      error: !!b.is_error,
      done: true,
    })
  }

  private stream(parent: string, event: any) {
    const e = event.event
    if (!e) return
    if (e.type === 'message_start') {
      this.streams.set(parent, { id: e.message?.id, blocks: new Map() })
      return
    }
    const stream = this.streams.get(parent) ?? { blocks: new Map<number, Block>() }
    this.streams.set(parent, stream)
    if (e.type === 'message_delta') {
      const i = this.rows.length - 1
      const last = this.rows[i]
      if (
        !parent &&
        e.delta?.stop_reason &&
        last?.kind === 'assistant' &&
        !last.completion &&
        Array.from(stream.blocks.values()).some((b) => b.type === 'text' && b.ref?.row === i)
      ) {
        const row = { ...last }
        markReply(row, event)
        this.rows[i] = row
        this.changed = Math.min(this.changed, i)
      }
      return
    }
    if (e.type === 'content_block_start' && e.content_block) {
      const b = e.content_block
      const block: Block = { type: b.type }
      if (b.type === 'text') {
        block.text = b.text || ''
        block.ref = this.prose(parent, b.text || '', undefined, event)
      } else if (isThought(b.type)) {
        block.ref = this.add(parent, { role: 'thought', name: 'Thinking' })
      } else if (isToolUse(b.type)) {
        block.ref = this.tool(parent, b, event)
        if (writeTool(b.name) || b.name === 'Read') block.path = new StreamPath(b.name === 'Write')
      } else if (isToolResult(b.type) && this.calls.has(b.tool_use_id)) {
        // Server tools can return in the same stream, long before the final message.
        this.result(parent, b, event)
      }
      stream.blocks.set(e.index, block)
      return
    }
    const block = stream.blocks.get(e.index)
    if (!block || block.finalized) return
    if (e.type === 'content_block_delta') {
      if (e.delta?.type === 'text_delta') {
        block.text = (block.text ?? '') + (e.delta.text ?? '')
        block.ref = this.prose(parent, block.text!, block.ref, event)
      } else if (e.delta?.type === 'input_json_delta' && block.ref) {
        const action = this.action(block.ref)
        const partial = action?.partial ?? ''
        const chunk = e.delta.partial_json
        if (typeof chunk !== 'string') return
        const path = block.path?.push(chunk)
        const patch: Partial<Action> = {}
        if (path) {
          if (action?.name !== 'Write') block.path = undefined
          patch.input = { ...(action?.input as object), [path.key]: path.path }
        }
        // Limit the code preview independently of the destination field.
        if (partial.length < previewLimit) patch.partial = (partial + chunk).slice(0, previewLimit)
        if (block.path?.tail && partial.length + chunk.length > previewLimit)
          patch.writeTail = block.path.tail.snapshot()
        if (path || patch.partial != null || patch.writeTail) this.patch(block.ref, patch)
      }
    } else if (e.type === 'content_block_stop' && block.ref) {
      if (isThought(block.type)) this.patch(block.ref, { done: true })
      else if (isToolUse(block.type)) this.startTool(block.ref, event)
    }
  }

  // The CLI emits a synthetic assistant message live and a wrapped local
  // command on disk. Neither is a new answer, even when sent mid-turn.
  private commandNotice(text: string, error = false) {
    text = text.trim()
    if (!text) return
    const set = /^Goal set: ([\s\S]+)$/.exec(text)
    if (set && !error) {
      this.goal = set[1].trim()
      this.lastReply = text
      return
    }
    if (!error && /^(Goal cleared: |No goal set\b)/.test(text)) this.goal = ''
    const i = this.rows.length - 1
    const last = this.rows[i]
    if (last?.kind === 'notice' && !last.completion && last.text === text && last.error === error) return
    if (last?.kind === 'user' && last.steer && last.text.startsWith('/')) {
      // A local command did not steer the model. Keep it next to its output.
      this.rows[i] = { ...last, steer: false }
      this.changed = Math.min(this.changed, i)
    }
    this.text('notice', text, undefined, error)
  }

  private commandOutput(text: string) {
    const output = text.match(/^<local-command-std(out|err)>([\s\S]*)<\/local-command-std\1>$/)
    if (!output) return false
    this.commandNotice(output[2], output[1] === 'err')
    return true
  }

  private assistant(parent: string, event: any, content: any[]) {
    if (
      event.message.model === '<synthetic>' &&
      content.every((b) => b?.type === 'text' && typeof b.text === 'string') &&
      !this.standaloneAgent &&
      mainTurnEvent(event)
    ) {
      const text = content.map((b) => b.text).join('\n')
      // On --resume the CLI may fill the unanswered interrupt marker with
      // a synthetic assistant block. It isn't a separate command receipt.
      const last = this.rows.at(-1)
      if (last?.kind === 'notice' && last.interrupted && text.trim() === 'No response requested.') return
      this.commandNotice(text)
      return
    }
    const stream = this.streams.get(parent)
    const matches = stream && (!stream.id || !event.message?.id || event.message.id === stream.id)
    content.forEach((b, i) => {
      if (typeof b?.type !== 'string') return
      const explicit = event.apiBlockIndex ?? (content.length > 1 ? i : undefined)
      const block = matches
        ? explicit != null
          ? stream.blocks.get(explicit)
          : Array.from(stream.blocks.values()).find((v) => v.type === b.type && !v.finalized)
        : undefined
      if (block) {
        block.finalized = true
        block.path = undefined
      }
      if (b.type === 'text' && typeof b.text === 'string') {
        const ref = this.prose(parent, b.text, block?.ref, event)
        if (block) block.ref = ref
      } else if (isToolUse(b.type)) this.startTool(this.tool(parent, b, event), event)
      else if (isThought(b.type)) {
        const ref = block?.ref ?? this.add(parent, { role: 'thought', name: 'Thinking' })
        const ms = event.thinkingDurationMs
        this.patch(ref, { done: true, duration: Number.isFinite(ms) && ms > 0 ? ms : undefined })
      } else if (isToolResult(b.type)) this.result(parent, b, event)
      else if (b.type !== 'text') {
        this.add(parent, { role: 'activity', name: b.type, output: b, done: true })
      }
    })
  }

  private user(parent: string, e: any, content: any[]) {
    for (const b of content) if (isToolResult(b?.type)) this.result(parent, b, e)
    const { images, text: raw } = promptBlocks(content, true)
    let text = raw.trim()
    if (!text && !images.length) return
    if (!images.length && isInterruptMarker(text)) {
      if (!parent) this.interrupted(e.uuid)
      return
    }
    const task = taskNotice(text)
    if (e.isMeta && !parent) {
      const report = readSubtaskNote(text)
      if (report) return this.subtaskResult(report.text, { status: 'completed', output: report.output })
    }
    if (internalPrompt(e) && !task) {
      // Saved sessions include the hidden Continue request. Its time closes
      // the pause without introducing another bubble or edit checkpoint.
      const last = this.rows.at(-1)
      if (
        !parent &&
        last?.kind === 'notice' &&
        last.interrupted &&
        this.timestamp != null &&
        isContinuation(e)
      ) {
        this.rows[this.rows.length - 1] = { ...last, resumedAt: this.timestamp }
        this.changed = Math.min(this.changed, this.rows.length - 1)
      }
      return
    }
    if (parent || task) {
      if (task && this.childTask(task.call, task.id)) return
      const progress = task ? text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim() : undefined
      const output = task ? text.match(/<result>([\s\S]*?)<\/result>/)?.[1]?.trim() : text
      // A closing receipt updates its launcher. A monitor's individual
      // output events still belong at the point where Claude received them.
      const ref = this.calls.get(task?.call || '') ?? this.calls.get(task?.id || '')
      const tool = ref && this.action(ref)?.name
      if (task && ref && (tool === 'Workflow' || (tool === 'Monitor' && task.state))) {
        this.patch(ref, { progress, done: true, error: task.state === 'failed' })
        return
      }
      this.add(parent, {
        role: 'activity',
        name: parent ? 'Agent' : 'Task',
        progress,
        output,
        done: true,
      })
      return
    }
    if (
      text.startsWith('<local-command-caveat>') ||
      text.startsWith('This session is being continued from a previous conversation')
    )
      return
    if (this.commandOutput(text)) return
    text = commandText(text)
    if (e.isReplay && this.rows.some((r) => r.kind === 'user' && r.text === text)) return
    // On disk the CLI records the interruption before the queued prompt.
    // Only join a direct successor that was sent before that interruption.
    // A new message typed after Stop must retain the original notice.
    const last = this.rows.at(-1)
    const handoff =
      last?.kind === 'notice' &&
      last.interrupted &&
      last.uuid &&
      e.parentUuid === last.uuid &&
      last.through != null &&
      Number.isFinite(e.sentAtMs) &&
      e.sentAtMs < last.through
    if (handoff) {
      this.rows.pop()
      this.changed = Math.min(this.changed, this.rows.length)
    }
    const queued = e.type === 'attachment'
    const inserted = this.text('user', text, images, false, queued || e.priority === 'next' || !!handoff)
    const row = this.rows[inserted.row] as TextRow
    if (images.length) {
      row.imageNames = restoredImageNames(e, images.length)
      row.imagePaths = imagePaths.get(e)
    }
    const id = e.attachment?.source_uuid || e.uuid
    if (id) this.prompts.set(id, inserted.row)
    // Only a canonical user message is a valid edit/rewind checkpoint.
    if (!queued && e.uuid) row.uuid = e.uuid
  }

  private subtaskResult(text: string, subtask: TextRow['subtask']) {
    this.subtaskResults = [...this.subtaskResults, { kind: 'notice', key: ++this.keys, text, subtask }]
  }
  private accept(e: any) {
    if (!e || typeof e.type !== 'string') return
    // The agent panel consumes these events directly. Remember only IDs
    // here, since late receipts can arrive without the parent envelope.
    if (!this.standaloneAgent && agentEventParent(e)) {
      const block = e.event?.content_block
      const content = block ? [block] : e.message?.content
      if (Array.isArray(content)) {
        for (const b of content) {
          if (typeof b?.type !== 'string') continue
          if (b.id && isToolUse(b.type)) this.childIds.add(b.id)
          if (isToolResult(b.type)) {
            if (b.tool_use_id) this.childIds.add(b.tool_use_id)
            const task = receiptTaskId(e, b)
            if (task) this.childIds.add(task)
          }
        }
      }
      return
    }
    if (
      e.type === 'attachment' &&
      e.attachment?.type === 'queued_command' &&
      e.attachment.commandMode === 'prompt'
    ) {
      const index = this.prompts.get(e.attachment.source_uuid || e.uuid)
      if (index != null) {
        this.changed = Math.min(this.changed, index)
        this.rows[index] = { ...(this.rows[index] as TextRow), steer: true }
        return
      }
    }
    if (e.uuid && e.type !== 'stream_event') {
      if (this.seen.has(e.uuid)) {
        const index = e.type === 'user' ? this.prompts.get(e.uuid) : undefined
        if (index != null && !(this.rows[index] as TextRow).uuid) {
          this.changed = Math.min(this.changed, index)
          this.rows[index] = { ...(this.rows[index] as TextRow), uuid: e.uuid }
        }
        return
      }
      this.seen.add(e.uuid)
    }
    const parent = this.standaloneAgent ? '' : e.parent_tool_use_id || ''
    // Live CLI frames can carry only written_at before the turn receipt.
    this.timestamp =
      !parent && e.type !== 'system' && e.type !== 'tool_progress'
        ? eventTime(e.timestamp ?? e.written_at)
        : undefined
    if (this.agentProgress) {
      const now = this.timestamp ?? e.ccgReceivedAt ?? Date.now()
      if (this.count === 1) this.agentProgress.reset(now)
      this.agentProgress.consume(e, now)
    }
    if (!parent && (turnFailed(e) || e.type === 'ccg_error' || e.type === 'ccg_exit')) {
      this.failure(e)
      return
    }
    switch (e.type) {
      case 'active_goal':
        if (this.standaloneAgent || !mainTurnEvent(e)) return
        if (e.value === null) this.goal = ''
        else if (typeof e.value?.condition === 'string') this.goal = e.value.condition.trim()
        break
      case 'stream_event':
        this.stream(parent, e)
        break
      case 'assistant':
      case 'user': {
        const body = e.message?.content
        const content = typeof body === 'string' ? [{ type: 'text', text: body }] : body
        if (!Array.isArray(content)) return
        if (e.type === 'assistant') this.assistant(parent, e, content)
        else this.user(parent, e, content)
        break
      }
      case 'result': {
        if (parent) return
        // Local stream-json can finish the goal loop without a separate
        // active_goal event. Queries and intermediate results are not final.
        if (e.terminal_reason === 'completed' && e.stop_reason === 'end_turn' && !e.ccgContinues)
          this.goal = ''
        // A tool_result ends one call. Only a turn result closes a trailing
        // group without prose, even when the next turn is already queued.
        const last = this.rows.at(-1)
        if (last?.kind === 'notice' && last.failure && last.text === failureDetail(e)) return
        if (last?.kind === 'group') {
          // A result carrying prose timestamps its own reply, not the last tool.
          this.group(this.rows.length - 1, !e.result).ended = true
        }
        // Some live streams stamp only the final result. Backfill its exact
        // matching reply without duplicating it or timestamping earlier rows.
        if (
          this.timestamp != null &&
          last?.kind === 'assistant' &&
          last.timestamp == null &&
          typeof e.result === 'string' &&
          last.text.trim() === e.result.trim()
        ) {
          this.rows[this.rows.length - 1] = { ...last, timestamp: this.timestamp }
          this.changed = Math.min(this.changed, this.rows.length - 1)
        }
        if (
          typeof e.result === 'string' &&
          e.result.trim() !== this.lastReply.trim() &&
          !(last?.kind === 'notice' && last.text.trim() === e.result.trim()) &&
          !(
            this.turnEnded &&
            /^(?:Interrupted|已中断|\[Request interrupted by user(?: for tool use)?\])$/.test(
              e.result.trim(),
            )
          )
        ) {
          // A zero-turn slash command may have only a final result.
          if (
            e.num_turns === 0 &&
            last?.kind === 'user' &&
            last.text.startsWith('/') &&
            !this.standaloneAgent
          )
            this.commandNotice(e.result)
          else this.prose('', e.result, undefined, e)
        }
        if (this.rows.length) {
          const i = this.rows.length - 1
          const tail = this.rows[i]
          // A queued slash command kept the preceding answer provisional.
          // Once the CLI confirms no model turn and no remaining work, fold
          // the earlier tools using that answer's own completion time.
          if (tail.kind === 'notice' && e.num_turns === 0 && !e.ccgContinues && !e.ccgPendingWork) {
            const command = this.rows[i - 1]
            const reply = this.rows[i - 2]
            if (
              command?.kind === 'user' &&
              command.text.startsWith('/') &&
              reply?.kind === 'assistant' &&
              reply.completion &&
              reply.pending === 'continuation'
            ) {
              this.rows[i - 2] = { ...reply, pending: undefined }
              this.changed = Math.min(this.changed, i - 2)
            }
          }
          this.changed = Math.min(this.changed, i)
          this.rows[i] = {
            ...tail,
            // A streamed reply may have started long before the turn finished.
            through: this.timestamp ?? tail.through,
            // The receipt supersedes the state at the start of streaming.
            pending: e.ccgContinues ? 'continuation' : e.ccgPendingWork,
            completion: { duration: e.duration_ms },
          }
        }
        this.streams.clear()
        this.turnEnded = true
        break
      }
      case 'tool_use_summary': {
        const ids = e.preceding_tool_use_ids
        if (!Array.isArray(ids) || !ids.length || typeof e.summary !== 'string' || !e.summary.trim())
          break
        const ref = this.calls.get(ids[0])
        if (!ref) break
        if (ids.length === 1) this.patch(ref, { summary: e.summary })
        else {
          // A delayed batch summary must not replace a newer call or become the
          // description of an arbitrary tool, another turn, or a nested agent.
          const group = this.rows[ref.row] as Group
          const last = group.actions.findLast((a) => a.role === 'tool')
          if (
            last?.toolUseId &&
            ids.includes(last.toolUseId) &&
            ids.every((id) => {
              const call = this.calls.get(id)
              return call?.row === ref.row && this.action(call)?.depth === 0
            })
          )
            this.group(ref.row, false).batchSummary = e.summary
        }
        break
      }
      case 'ccg_tool_decision': {
        const ref = this.calls.get(e.tool_use_id)
        const item = this.action(ref)
        if (!ref || !item || !toolRunning(item)) break
        if (!e.allow)
          this.patch(ref, { toolStarted: undefined, toolApproved: false, done: true, error: true })
        else if (timedTool(item.name))
          this.patch(ref, { toolStarted: e.ccgReceivedAt, toolApproved: true })
        break
      }
      case 'tool_progress': {
        const ref = this.calls.get(e.tool_use_id)
        const item = this.action(ref)
        if (!ref || !item || item.done) break
        const patch: Partial<Action> = {}
        if (typeof e.description === 'string' && e.description.trim()) patch.summary = e.description
        const seconds = e.elapsed_time_seconds
        if (Number.isFinite(seconds) && seconds >= 0 && canTime(item)) {
          const at = eventTime(e.timestamp ?? e.written_at) ?? e.ccgReceivedAt
          if (item.toolApproved && item.toolStarted != null && Number.isFinite(at)) {
            patch.progress = Math.max(0, Math.floor((at - item.toolStarted) / 1000)) + 's'
          } else {
            patch.progress = seconds + 's'
            if (Number.isFinite(at))
              patch.toolStarted = Math.min(item.toolStarted ?? at, at - seconds * 1000)
          }
        }
        if (patch.summary || patch.progress) this.patch(ref, patch)
        break
      }
      case 'attachment': {
        const a = e.attachment
        if (a?.type === 'queued_command' && a.commandMode === 'prompt') {
          if (a.source_uuid && a.source_uuid !== e.uuid) {
            if (this.seen.has(a.source_uuid)) return
            this.seen.add(a.source_uuid)
          }
          const body = typeof a.prompt === 'string' ? [{ type: 'text', text: a.prompt }] : a.prompt
          if (Array.isArray(body)) this.user(parent, e, body)
        }
        break
      }
      case 'ccg_subtask':
        this.subtaskResult(e.text, { id: e.id, status: e.status, output: e.output })
        break
      case 'ccg_notice': {
        const text = printable(e.text || e.message)
        if (/^(?:Interrupted|已中断)$/.test(text.trim())) this.interrupted()
        else if (e.ccgInterrupted) this.interrupted(e.uuid, text)
        else if (text) this.text('notice', text)
        break
      }
      case 'system':
        if (['task_started', 'task_progress', 'task_notification'].includes(e.subtype)) {
          if (this.childTask(e.tool_use_id, e.task_id)) break
          const ref =
            this.calls.get(e.tool_use_id) ||
            this.calls.get(e.task_id) ||
            this.add(parent, { role: 'activity', name: e.task_type || 'Task' })
          if (e.task_id) this.calls.set(e.task_id, ref)
          if (e.subtype === 'task_started') this.startTool(ref, e)
          // Launch and task lifetime are independent. A background heartbeat
          // must not reopen its completed launcher or clear a real tool error.
          this.patch(ref, {
            progress: e.summary || e.description || (e.status === 'failed' ? undefined : e.status),
            ...(e.subtype === 'task_notification' && { done: true }),
            ...(e.status === 'failed' && { error: true }),
          })
        } else if (
          e.subtype === 'local_command' &&
          mainTurnEvent(e) &&
          !e.isMeta &&
          typeof e.content === 'string'
        ) {
          this.commandOutput(e.content.trim())
        } else if (e.subtype === 'compact_boundary' && (this.standaloneAgent || mainTurnEvent(e))) {
          const notice = this.text('notice', 'compact_boundary')
          if ((e.compact_metadata ?? e.compactMetadata)?.trigger === 'manual') {
            const row = this.rows[notice.row] as TextRow
            row.manualCompact = true
          }
        }
        break
    }
  }
}
