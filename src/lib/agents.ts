import type { WorkflowView } from './workflows'
import type { Action } from './fold/feed'
import { internalPrompt } from './claude'
import { eventTime } from './fold/time'
import { isToolResult, isToolUse } from './streamProgress'
import {
  reportedState,
  resultState,
  savedTaskState,
  taskNotice,
  taskState,
  toolReceipt,
  type RunState,
} from './taskState'

// Agent tool calls, CLI tasks and saved transcripts use three different IDs.
// Link those IDs explicitly. Descriptions are never unique (especially in a team).
export type AgentFile = {
  id: string
  workflowRunId?: string
  workflowPhase?: string
  toolUseId?: string
  parentAgentId?: string
  modified: number
  bytes: number
  name?: string
  agentType?: string
  description?: string
  model?: string
  status?: string
}
export type AgentView = {
  key: string
  id?: string
  taskId?: string
  parent?: string
  type?: string
  name?: string
  title?: string
  prompt?: string
  model?: string
  progress?: string
  background?: boolean
  status: RunState
  started?: number
  usage?: { total_tokens?: number; duration_ms?: number; tool_uses?: number }
  lastTool?: string
  action?: Action
  toolCount: number
  output?: unknown
  error?: boolean
  file?: AgentFile
  events: any[]
}

type Tasks = Record<string, any>
const done = (task: any) => {
  const state = taskState(task)
  return state === 'completed' || state === 'failed' || state === 'stopped'
}
export const taskRunning = (task: any) => taskState(task) === 'running'
export const isWorkflow = (task: any) =>
  task?.task_type === 'local_workflow' || Array.isArray(task?.workflow_progress)
export const isAgent = (task: any) =>
  task &&
  !isWorkflow(task) &&
  !task.workflow_run_id &&
  !task.workflowRunId &&
  (task.task_type
    ? ['agent', 'local_agent', 'remote_agent', 'in_process_teammate'].includes(task.task_type)
    : !!task.subagent_type)

export function runningWorkflows(tasks: Tasks) {
  return Object.values(tasks).filter((task) => isWorkflow(task) && taskRunning(task)).length
}

export function runningAgents(tasks: Tasks) {
  return Object.values(tasks).filter((task) => isAgent(task) && taskRunning(task)).length
}

// A subagent type is a role, never a display name. Some adapters also
// copy the default type into explicit name/description fields.
export function agentLabel(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue
    const label = value.trim().split(/\r?\n/, 1)[0].trim()
    if (label && !/^general[-_ ]purpose$/i.test(label)) return label
  }
}

// The footer indexes events incrementally, while the side panel can also
// replay archives. Resolve the same launch identity and current tool in both.
function agentTask(task: any, launch: AgentView) {
  const title = agentLabel(launch.title, task.ccgAgentTitle, task.task_description, task.description)
  const lastTool = task.last_tool_name || launch.action?.name
  return {
    name: agentLabel(launch.name, task.agent_name, task.name),
    title,
    lastTool,
    action: launch.action?.name === lastTool ? launch.action : undefined,
    progress: task.summary || task.error || (task.description !== title ? task.description : ''),
  }
}

function agentTool(block: any): Action {
  return { role: 'tool', depth: 0, name: block.name, toolUseId: block.id, input: block.input }
}

export function agentEventParent(event: any): string | undefined {
  if (
    event.parent_tool_use_id &&
    !event.workflow_run_id &&
    !event.workflowRunId &&
    ['assistant', 'user', 'stream_event', 'tool_progress'].includes(event.type)
  )
    return event.parent_tool_use_id
}

const metric = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined)
const stamp = (value: unknown) => metric(value) ?? eventTime(value)

// Notifications and patches can report just one counter. Replay the same
// partial updates as the live index, without starting a clock for old rows.
export function taskUsage(event: any, prior?: AgentView['usage']) {
  const patch = event?.patch
  const duration =
    metric(patch?.usage?.duration_ms) ??
    metric(patch?.duration_ms) ??
    metric(event?.usage?.duration_ms) ??
    metric(event?.duration_ms)
  const tokens = metric(patch?.usage?.total_tokens) ?? metric(event?.usage?.total_tokens)
  const tools = metric(patch?.usage?.tool_uses) ?? metric(event?.usage?.tool_uses)
  if (duration == null && tokens == null && tools == null) return prior
  const usage = { ...prior }
  if (duration != null) usage.duration_ms = duration
  if (tokens != null) usage.total_tokens = tokens
  if (tools != null) usage.tool_uses = tools
  return usage
}

// Reports are cumulative and can be partial. Only a new run starts fresh.
// While running, started is the clock origin adjusted for any paused time.
function mergeTask(prior: any, event: any, now: number) {
  // A patch contributes to this snapshot only. Do not let it override future reports.
  const { patch, ...fields } = event
  const task = { ...prior, ...fields, ...patch }
  if (isAgent(task)) {
    // Progress reports may replace description with the current step.
    task.ccgAgentTitle = agentLabel(prior?.ccgAgentTitle, task.task_description, task.description)
    task.agent_name = agentLabel(task.agent_name, prior?.agent_name, task.name)
  }
  const state = taskState(task)
  if (state === 'paused' && task.subtype === 'task_notification') task.subtype = 'task_updated'
  if (done(task)) {
    task.status = state
    task.subtype = 'task_notification'
  }
  const update = taskUsage(event)
  const usage = { ...prior?.usage, ...update }
  const reported = update?.duration_ms
  const previous = metric(prior?.usage?.duration_ms) ?? metric(prior?.duration_ms)
  const start =
    stamp(event.started) ??
    stamp(event.start_time_ms) ??
    stamp(event.start_time) ??
    stamp(event.started_at) ??
    stamp(event.startTime) ??
    (event.subtype === 'task_started' && !event.inSnapshot ? eventTime(event.timestamp) : undefined)
  let elapsed = reported ?? previous
  if (taskRunning(task)) {
    // A first snapshot may describe a process already several minutes old.
    const origin = prior?.status === 'paused' ? now : (prior?.started ?? start ?? now)
    task.started = Math.min(origin, now - (elapsed ?? 0))
  } else if (reported === undefined && (!prior || taskRunning(prior))) {
    const origin = prior?.started ?? start
    if (origin != null) elapsed = Math.max(0, now - origin, previous ?? 0)
  }
  if (elapsed != null) task.duration_ms = usage.duration_ms = elapsed
  if (Object.keys(usage).length) task.usage = usage
  return task
}

export function updateTasks(tasks: Tasks, message: any): Tasks {
  if (message.subtype === 'background_tasks_changed' && Array.isArray(message.tasks)) {
    const next = { ...tasks }
    const now = Date.now()
    const present = new Set<string>()
    for (const entry of message.tasks) {
      const id = entry.task_id
      if (!id) continue
      present.add(id)
      const old = tasks[id]
      const prior = old?.run_id && entry.run_id && old.run_id !== entry.run_id ? undefined : old
      // A delayed snapshot of the same run must not undo its final outcome.
      if (prior && done(prior) && !done(entry)) continue
      next[id] = mergeTask(
        prior,
        {
          ...entry,
          subtype: 'task_started',
          is_backgrounded: true,
          inSnapshot: true,
        },
        now,
      )
    }
    for (const [id, old] of Object.entries(tasks)) {
      if (old.inSnapshot && !present.has(id) && old.subtype !== 'task_notification') {
        // Disappearance only ends live tracking. The final result can arrive later.
        next[id] = mergeTask(
          old,
          { subtype: 'task_notification', status: undefined, inSnapshot: false },
          now,
        )
      }
    }
    return next
  }
  const id = message.task_id
  if (
    !id ||
    !['task_started', 'task_progress', 'task_updated', 'task_notification'].includes(message.subtype)
  )
    return tasks
  const old = tasks[id]
  const start = message.subtype === 'task_started'
  const changedRun = old?.run_id && message.run_id && old.run_id !== message.run_id
  if (!start && changedRun) return tasks
  // A heartbeat can arrive after removal from the live snapshot. Only a
  // launch or a fresh snapshot may restore it. Still accept its final outcome.
  if (old?.subtype === 'task_notification') {
    if (start && old.run_id && old.run_id === message.run_id && done(old)) return tasks
    if (
      !start &&
      message.subtype !== 'task_notification' &&
      (done(old) || !done(message.patch ?? message))
    )
      return tasks
  }
  const restart = start && old && (changedRun || done(old))
  const task = mergeTask(restart ? undefined : old, message, Date.now())
  if (restart) task.inSnapshot = old.inSnapshot
  return { ...tasks, [id]: task }
}

function agentResultId(event: any, block: any) {
  const id = toolReceipt(event, block)?.agentId || event.agentId
  if (typeof id === 'string' && id) return id
  const content = block.content
  const blocks = Array.isArray(content) ? content : [{ text: content }]
  for (const block of blocks) {
    const id = block?.text?.match?.(/^agentId:\s*([A-Za-z0-9_-]{1,128})\b/m)?.[1]
    if (id) return id as string
  }
}

// Claude returns a routing receipt instead of an answer for background work.
export function agentReceipt(value: any) {
  const first = Array.isArray(value) ? value[0]?.text : value
  return typeof first === 'string' && /^Async agent launched successfully\b/.test(first)
}

export function agentAnswer(text: string) {
  return text
    .replace(/\s*<usage>[\s\S]*?<\/usage>\s*$/, '')
    .replace(/\s*^agentId:\s*[\w-]+[^\n]*\s*$/m, '')
    .trim()
}

// A saved tool result can retain the CLI's trailing usage block even when
// the structured receipt has been removed from the replay.
function receiptUsage(result: any, block: any): AgentView['usage'] {
  const content = block.content
  const tail = Array.isArray(content) ? content.at(-1)?.text : content
  const footer =
    typeof tail === 'string' ? tail.slice(-512).match(/<usage>([^<]*)<\/usage>\s*$/)?.[1] : undefined
  const usage: NonNullable<AgentView['usage']> = {}
  for (const match of footer?.matchAll(/^\s*(total_tokens|duration_ms|tool_uses):\s*(\d+)\s*$/gm) || [])
    usage[match[1] as keyof typeof usage] = Number(match[2])
  const data = result?.usage ?? block.usage
  const tokens = metric(data?.total_tokens) ?? metric(result?.totalTokens)
  const duration =
    metric(data?.duration_ms) ?? metric(result?.totalDurationMs) ?? metric(result?.durationMs)
  const tools = metric(data?.tool_uses) ?? metric(result?.totalToolUseCount)
  if (tokens != null) usage.total_tokens = tokens
  if (duration != null) usage.duration_ms = duration
  if (tools != null) usage.tool_uses = tools
  if (Object.keys(usage).length) return usage
}

// A worker is a detail view scoped to one run, never a member of the
// main conversation's agent catalog. An ID alone cannot identify a log.
export function workflowAgent(run: WorkflowView, id: string, files: AgentFile[]): AgentView | undefined {
  if (!id) return
  for (const phase of run.phases) {
    const worker = phase.workers.find((w) => w.id === id)
    if (!worker) continue
    const file = run.runId ? files.find((f) => f.workflowRunId === run.runId && f.id === id) : undefined
    return {
      key: run.key + '/' + id,
      id,
      file,
      title: worker.name || file?.description,
      type: phase.title,
      model: file?.model,
      lastTool: worker.tool,
      started: worker.started,
      toolCount: 0,
      events: [],
      usage: { total_tokens: worker.tokens, duration_ms: worker.duration },
      status: worker.state,
    }
  }
}

// The footer consumes this index incrementally. The panel replays the same rules
// with the local transcript catalog when it is opened.
export function createAgentIndex() {
  const entries = new Map<string, AgentView>()
  function entry(key: string): AgentView {
    let row = entries.get(key)
    if (!row) {
      row = { key, status: 'history', toolCount: 0, events: [] }
      entries.set(key, row)
    }
    return row
  }
  let turn = 0
  const invocations = new Map<string, number | undefined>()
  const childCalls = new Map<string, AgentView>()
  const pending = new Map<AgentView, Action[]>()
  const workflowCalls = new Set<string>()
  const byId = new Map<string, AgentView>()
  // An agent can outlive many tool calls. Keep its latest pending call, or
  // the last receipt with a resting icon when all parallel calls have ended.
  function patchChild(id: string, patch: Partial<Action>) {
    const owner = childCalls.get(id)
    const calls = owner && pending.get(owner)
    if (!owner || !calls) return
    const i = calls.findIndex((call) => call.toolUseId === id)
    if (i < 0) return
    const updated = { ...calls[i], ...patch }
    if (updated.done) calls.splice(i, 1)
    else calls[i] = updated
    owner.action = calls.at(-1) ?? updated
    owner.lastTool = owner.action.name
  }
  function record(event: any) {
    const parent = event.parent_tool_use_id
    if (workflowCalls.has(parent) || event.workflow_run_id || event.workflowRunId) return
    // Permission replies identify the call, but carry no parent envelope.
    if (event.type === 'ccg_tool_decision') {
      childCalls.get(event.tool_use_id)?.events.push(event)
      if (!event.allow) patchChild(event.tool_use_id, { done: true, error: true })
      return
    }
    if (event.type === 'system' && event.task_id) {
      // A terminal task notification can be the only receipt for a child's tool.
      if (event.subtype === 'task_notification') {
        childCalls.get(event.tool_use_id)?.events.push(event)
        patchChild(event.tool_use_id, { done: true, error: event.status === 'failed' })
      }
      const row = entries.get(event.tool_use_id) ?? byId.get(event.task_id)
      if (row) {
        byId.set(event.task_id, row)
        row.status = savedTaskState(event) ?? row.status
        row.usage = taskUsage(event, row.usage)
      }
      return
    }
    if (agentEventParent(event)) {
      const row = entry(parent)
      row.id ||= event.agent_id
      if (row.id) byId.set(row.id, row)
      row.title ||= agentLabel(event.task_description)
      // A progress frame can carry identity after compaction, but without
      // the tool it updates there is nothing to render in a live timeline.
      if (event.type === 'tool_progress') {
        if (!childCalls.has(event.tool_use_id)) return
        const summary = agentLabel(event.description)
        if (summary) patchChild(event.tool_use_id, { summary })
      }
      row.events.push(event)
      if (event.type === 'assistant' && event.message?.model) row.model = event.message.model
    }
    if (event.type === 'result' && !parent) turn++
    const data = event.message?.content
    if (
      !parent &&
      event.type === 'user' &&
      !internalPrompt(event) &&
      (typeof data === 'string' || (Array.isArray(data) && data.some((b: any) => b?.type === 'text')))
    )
      turn++
    let blocks: any[]
    if (event.type === 'stream_event' && event.event?.type === 'content_block_start')
      blocks = [event.event.content_block]
    else if ((event.type === 'assistant' || event.type === 'user') && Array.isArray(data)) blocks = data
    else if (event.type === 'user' && typeof data === 'string') blocks = [{ type: 'text', text: data }]
    else return
    let receipts: Map<AgentView, any[]> | undefined
    for (const block of blocks) {
      if (isToolUse(block?.type) && block.id) {
        if (block.name === 'Workflow') workflowCalls.add(block.id)
        if (parent) {
          const caller = entry(parent)
          if (!childCalls.has(block.id)) {
            caller.toolCount++
            caller.lastTool = block.name
            caller.action = agentTool(block)
            childCalls.set(block.id, caller)
            const calls = pending.get(caller) ?? []
            calls.push(caller.action)
            pending.set(caller, calls)
          } else if (block.input) patchChild(block.id, { input: block.input })
        }
        if (block.name !== 'Agent' && block.name !== 'Task') continue
        const input = block.input || {}
        const row = entry(block.id)
        invocations.set(row.key, turn)
        row.parent ||= parent
        row.title = agentLabel(input.description, row.title)
        row.name = agentLabel(input.name, row.name)
        row.type = input.subagent_type
        row.prompt = input.prompt
        row.model ||= input.model
        row.background = input.run_in_background
      } else if (isToolResult(block?.type)) {
        // Late receipts can lose their parent. Route only the matching blocks
        // to each open timeline, keeping one event per UUID per child.
        const owner = !parent && childCalls.get(block.tool_use_id)
        if (owner) {
          receipts ??= new Map()
          const batch = receipts.get(owner) ?? []
          batch.push(block)
          receipts.set(owner, batch)
        }
        patchChild(block.tool_use_id, { done: true, error: !!block.is_error })
        const row = entries.get(block.tool_use_id)
        if (!row || !invocations.has(row.key)) continue
        invocations.set(row.key, undefined)
        const result = toolReceipt(event, block)
        row.id = agentResultId(event, block) || row.id
        if (row.id) byId.set(row.id, row)
        if (result?.taskId) byId.set(result.taskId, row)
        const receipt = receiptUsage(result, block)
        if (receipt) row.usage = { ...row.usage, ...receipt }
        row.output = block.content
        row.background ||=
          result?.isAsync || result?.status === 'async_launched' || agentReceipt(block.content)
        if (row.status === 'history') {
          const answered =
            typeof block.content === 'string'
              ? !!block.content.trim()
              : Array.isArray(block.content) && block.content.length > 0
          row.status =
            resultState(block, result) ?? (row.background || !answered ? 'history' : 'completed')
        }
        row.error = row.status === 'failed'
      } else if (event.type === 'user' && block?.type === 'text') {
        const notice = taskNotice(block.text)
        if (!notice?.state) continue
        const row = entries.get(notice.call ?? '') ?? byId.get(notice.id ?? '')
        if (row) row.status = notice.state
      }
    }
    receipts?.forEach((content, owner) => {
      owner.events.push(
        event.type === 'stream_event' ? event : { ...event, message: { ...event.message, content } },
      )
    })
  }
  function rows(
    tasks: Tasks,
    {
      files = [],
      busy = false,
      history = false,
    }: {
      files?: AgentFile[]
      busy?: boolean
      history?: boolean
    } = {},
  ) {
    // A parent_tool_use_id routes progress. It is not proof of an Agent launch:
    // detached shell commands can also report progress under a parent call.
    const result = new Map<string, AgentView>()
    const aliases = new Map<string, AgentView>()
    // A task snapshot may omit its call ID. Join the catalog before adding
    // rows so the launch and its task never occupy two separate slots.
    const launches = new Map<string, string>()
    for (const file of files) {
      if (!file.workflowRunId && file.toolUseId) launches.set(file.id, file.toolUseId)
    }
    function view(call: string | undefined, id: string) {
      call ||= launches.get(id)
      const source = entries.get(call || '') ?? byId.get(id)
      const key = source?.key ?? (call || id)
      const existing = result.get(key) ?? aliases.get(id)
      if (existing) return existing
      const row: AgentView = source
        ? { ...source }
        : { key, status: 'history', toolCount: 0, events: [] }
      result.set(key, row)
      if (row.id) aliases.set(row.id, row)
      return row
    }
    for (const [key, pendingTurn] of invocations) {
      if (history || pendingTurn != null) view(key, key)
    }
    for (const task of Object.values(tasks)) {
      if (
        !task.task_id ||
        task.workflow_run_id ||
        task.workflowRunId ||
        isWorkflow(task) ||
        workflowCalls.has(task.parent_tool_use_id)
      )
        continue
      if (!isAgent(task) && (task.task_type || !invocations.has(task.tool_use_id))) continue
      const row = view(task.tool_use_id, task.task_id)
      row.taskId = task.task_id
      row.parent ||= task.parent_task_id || task.parent_tool_use_id || task.parent_agent_id
      row.type ||= task.subagent_type
      Object.assign(row, agentTask(task, row))
      row.prompt ||= task.prompt
      row.started = task.started
      row.background = task.is_backgrounded ?? row.background
      row.usage = taskUsage(task, row.usage)
      row.status = taskState(task, row.status)
      aliases.set(task.task_id, row)
    }
    for (const file of files) {
      if (file.workflowRunId) continue
      const row = view(file.toolUseId, file.id)
      row.id = file.id
      aliases.set(file.id, row)
      row.file = file
      row.type ||= file.agentType
      row.title ||= agentLabel(file.description)
      row.name ||= agentLabel(file.name)
      row.model ||= file.model
      row.parent ||= file.parentAgentId
      // "finished" alone must not mask an explicit failure or cancellation.
      if (!row.taskId || row.status === 'history') {
        const state = reportedState(file.status)
        if (state === 'stopped' || (state === 'failed' && row.status !== 'stopped')) row.status = state
        else if (state && (row.status === 'history' || row.status === 'running')) row.status = state
      }
    }
    const snapshot = [...result.values()]
    for (const row of snapshot) {
      if (row.parent) row.parent = aliases.get(row.parent)?.key ?? row.parent
    }
    // A nested call can run synchronously without its own task_started event.
    // Its lifetime is bounded by the caller, even between main turns.
    for (const { row } of agentHierarchy(snapshot)) {
      const call = invocations.get(row.key)
      if (row.taskId || row.status !== 'history' || call == null) continue
      if (row.parent ? result.get(row.parent)?.status === 'running' : busy && call === turn)
        row.status = 'running'
    }
    return snapshot
  }
  return { record, rows }
}

export function agentRows(events: readonly any[], tasks: Tasks, files: AgentFile[], busy: boolean) {
  const index = createAgentIndex()
  for (const event of events) index.record(event)
  return index.rows(tasks, { files, busy, history: true })
}

// Parent IDs have been resolved to stable keys. Only indent under a visible
// parent in the same section, and keep every row even with cyclic metadata.
export function agentHierarchy<T extends { key: string; parent?: string }>(items: readonly T[]) {
  const children = new Map<string, T[]>()
  const keys = new Set(items.map((row) => row.key))
  const roots: T[] = []
  for (const row of items) {
    if (!row.parent || !keys.has(row.parent)) roots.push(row)
    else {
      if (!children.has(row.parent)) children.set(row.parent, [])
      children.get(row.parent)!.push(row)
    }
  }
  const ordered: { row: T; depth: number }[] = []
  function append(row: T, depth = 0) {
    if (!keys.delete(row.key)) return
    ordered.push({ row, depth })
    for (const child of children.get(row.key) ?? []) append(child, depth + 1)
  }
  for (const row of roots) append(row)
  if (keys.size) for (const row of items) append(row)
  return ordered
}

export function agentSections(rows: readonly AgentView[]) {
  const live: AgentView[] = []
  const history: AgentView[] = []
  for (const row of rows) {
    if (row.status === 'running' || row.status === 'paused') live.push(row)
    else history.push(row)
  }
  // Keep launch order while agents work. Each log write changes the mtime,
  // and moving even a keyed row restarts its SVG animations in WebView2.
  const updated = (row: AgentView) => row.file?.modified || row.started || 0
  history.sort((a, b) => updated(b) - updated(a))
  return { live, history }
}
