import { readable } from 'svelte/store'
import { SvelteSet } from 'svelte/reactivity'
import { TokenMotion } from './tokenMotion'

const idleMs = 10_000
const nextSecond = (now: number, since: number) =>
  now + Math.ceil(1000 - (Math.max(0, now - since) % 1000))
export const isThought = (type: string) => type === 'thinking' || type === 'redacted_thinking'
export const isToolUse = (type: unknown) => typeof type === 'string' && type.endsWith('tool_use')
export const isToolResult = (type: unknown) => typeof type === 'string' && type.endsWith('tool_result')
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

// A forwarded or replayed frame can update its own transcript, never the
// active request's clock, retry state or completion.
export function mainTurnEvent(event: any) {
  return (
    !!event &&
    !(
      event.parent_tool_use_id ||
      event.parentToolUseId ||
      event.agent_id ||
      event.agentId ||
      event.isSidechain ||
      event.isReplay
    )
  )
}

// Only retain counts, never partial prompts, tool inputs or thinking text.
// Keep fractions across deltas so splitting a word into tiny packets is free.
function estimate(value: unknown) {
  if (typeof value !== 'string') return 0
  let units = 0
  for (const ch of value) units += ch.charCodeAt(0) < 128 ? 1 : 4
  return units / 4
}

function thought() {
  return { system: 0, stream: 0, text: 0 }
}

export class StreamProgress {
  constructor(private readonly scope: 'main' | 'agent' = 'main') {
    // Only live workspaces participate in the update guard. Agent progress
    // can also be reconstructed while rendering a saved transcript.
    this.runningTools = scope === 'main' ? new SvelteSet() : new Set()
  }
  get hasOpenTools() {
    return this.runningTools.size > 0
  }
  readonly counter = new TokenMotion()
  readonly compactCounter = new TokenMotion()
  private started = 0
  private lastOutput = 0
  private lastHeartbeat = 0
  private inThought = false
  private toolStarted?: number
  private groupStarted?: number
  private readonly runningTools: Set<string>
  private complete = 0
  private confirmed = 0
  private estimatedPrefix = false
  private approximate = false
  private partial = 0
  private exact?: number
  private thinking = thought()
  private messages = new Set<string>()
  private recent = new Set<string>()
  private streaming = false
  private closed: false | 'message' | 'tool' = false

  // Align the shared ticks to the visible call. Its first 8s and later whole
  // seconds can fall between the turn's half-second ticks.
  followTool(started?: number, groupStarted?: number) {
    this.toolStarted = started
    this.groupStarted = groupStarted
    this.refresh?.()
    return () => {
      if (this.toolStarted === started && this.groupStarted === groupStarted) {
        this.toolStarted = this.groupStarted = undefined
      }
    }
  }

  // The label and elapsed time share one clock, only while the turn is visible.
  // Wake at the exact phase boundary even when it falls between display ticks.
  private refresh?: () => void
  readonly clock = readable({ ...this.timing(0), thinking: false, now: 0 }, (set) => {
    let timer: number
    const refresh = () => {
      clearTimeout(timer)
      const now = Date.now()
      const sample = this.timing(now)
      // A stalled thought and a quiet tool receipt share the wait label,
      // but only an actual thought should display the Claude mark.
      set({ ...sample, thinking: this.inThought, now })
      if (document.hidden) return
      const tick = Math.min(
        this.groupStarted == null ? now + 500 : nextSecond(now, this.groupStarted),
        this.toolStarted == null ? Infinity : nextSecond(now, this.toolStarted),
      )
      const next = Math.min(tick, this.waitAt > now ? this.waitAt : Infinity)
      timer = window.setTimeout(refresh, next - now)
    }
    // Feed can replay a whole batch while Svelte derives the visible rows.
    // Publish only the final state of that batch, after projection and before paint.
    let queued = false
    const schedule = () => {
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (this.refresh === schedule) refresh()
      })
    }
    this.refresh = schedule
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      this.refresh = undefined
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  })

  reset(now: number) {
    this.started = this.lastOutput = now
    this.lastHeartbeat = this.complete = this.partial = this.confirmed = 0
    this.approximate = this.estimatedPrefix = this.streaming = this.closed = false
    this.exact = undefined
    this.thinking = thought()
    this.inThought = false
    this.toolStarted = this.groupStarted = undefined
    this.runningTools.clear()
    this.messages.clear()
    this.recent.clear()
    this.counter.reset()
    this.compactCounter.reset()
    this.refresh?.()
  }

  private finish() {
    this.complete += this.exact ?? Math.ceil(this.partial)
    this.approximate ||= this.exact == null && this.partial > 0
    this.partial = 0
    this.exact = undefined
    this.thinking = thought()
    this.streaming = false
    this.closed = 'message'
  }

  consume(event: any, now: number) {
    const before = this.tokens
    const wasWaiting = now >= this.waitAt
    const wasThinking = this.inThought
    this.record(event, now)
    if (this.tokens !== before) this.counter.set(this.tokens, performance.now())
    if (wasThinking !== this.inThought || (wasWaiting && now < this.waitAt)) this.refresh?.()
  }

  private get tokens() {
    return this.complete + (this.exact ?? Math.ceil(this.partial))
  }

  private record(event: any, now: number) {
    if (event?.isReplay || (this.scope === 'main' && !mainTurnEvent(event))) return
    if (event.uuid) {
      if (this.recent.has(event.uuid)) return
      if (this.recent.size >= 512) this.recent.delete(this.recent.values().next().value!)
      this.recent.add(event.uuid)
    }
    const frame = event.type === 'stream_event' ? event.event : null
    const signal = event.type === 'system' ? event.subtype : undefined
    if (event.type === 'tool_progress') {
      // A delayed heartbeat from a completed or detached call cannot wake
      // the previous icon or restart the wait for the next response.
      if (!event.tool_use_id || this.runningTools.has(event.tool_use_id)) this.lastHeartbeat = now
      return
    }
    if (signal === 'task_notification' || (event.type === 'ccg_tool_decision' && !event.allow)) {
      if (this.runningTools.delete(event.tool_use_id)) {
        this.lastHeartbeat = now
        if (this.closed) this.closed = 'tool'
      }
      return
    }
    // Server tools return inside the assistant stream. Local tools usually
    // return in a user envelope. Both start a fresh idle interval.
    if (frame?.type === 'content_block_start') this.toolBlock(frame.content_block, now)
    else if (
      (event.type === 'assistant' || event.type === 'user') &&
      Array.isArray(event.message?.content)
    ) {
      for (const block of event.message.content) this.toolBlock(block, now)
    }
    if (signal === 'api_retry' || signal === 'compact_boundary' || event.status === 'compacting')
      this.inThought = false
    if (signal === 'status' || signal === 'compact_boundary') {
      // Claude reports cumulative summary characters, not reply tokens.
      // Use the text estimate without adding the summary to the turn total.
      const chars = event.compact_output_chars
      if (signal === 'compact_boundary' || event.status !== 'compacting' || chars === 0)
        this.compactCounter.reset()
      else if (valid(chars)) this.compactCounter.set(Math.ceil(chars / 4), performance.now())
      this.lastHeartbeat = now
      return
    }
    if (event.type === 'result') {
      this.compactCounter.reset()
      this.inThought = false
      this.finish()
      const total = event.usage?.output_tokens
      if (valid(total)) {
        // One continuous run may answer several steers in separate turns.
        // Each result corrects just the counters since the previous receipt.
        this.complete = this.confirmed + total
        this.approximate = this.estimatedPrefix
      }
      this.confirmed = this.complete
      this.estimatedPrefix = this.approximate
      return
    }
    const system = signal === 'thinking_tokens'
    if (frame?.type === 'message_start') {
      const id = frame.message?.id
      if (id && this.messages.has(id)) return
      this.finish()
      this.inThought = false
      if (id) this.messages.add(id)
      this.streaming = true
      this.closed = false
      return
    }
    // During streaming the CLI also sends an assistant envelope per block,
    // often with the same placeholder output_tokens (1) as message_start.
    if (event.type === 'assistant' && !this.streaming && !event.error) {
      const id = event.message?.id
      const output = event.message?.usage?.output_tokens
      // An unstreamed reply can arrive without usage or an id. It still
      // ends a waiting state, but must not invent any tokens.
      if (event.message?.content?.length) {
        this.lastHeartbeat = now
        const content = event.message.content
        const last = Array.isArray(content) ? content.at(-1)?.type : undefined
        if (!isToolResult(last)) this.inThought = isThought(last)
      }
      if (id && !this.messages.has(id) && valid(output) && output) {
        this.messages.add(id)
        this.complete += output
        this.lastOutput = now
      }
      return
    }
    // Some adapters omit message_start or even the opening block after a
    // tool. Only new content may reopen the stream, never late usage.
    if (
      (this.closed && frame?.type === 'content_block_start') ||
      (this.closed === 'tool' && (system || frame?.delta?.type === 'thinking_delta'))
    ) {
      this.closed = false
      this.streaming = true
    }
    if (this.closed || (!frame && !system)) return
    const block = frame?.content_block?.type
    const delta = frame?.delta
    if (frame?.type === 'content_block_start') {
      this.thinking = thought()
      if (!isToolResult(block)) this.inThought = isThought(block)
      this.lastHeartbeat = now
    }
    // Keep the mark across block boundaries until the next action is known.
    if (frame?.type === 'message_stop') {
      this.finish()
      return
    }
    if (frame?.type === 'message_delta') {
      const output = frame.usage?.output_tokens
      if (valid(output)) {
        if (output > (this.exact ?? Math.ceil(this.partial))) this.lastOutput = now
        this.exact = output
      }
      return
    }
    let added = 0
    if (system || delta?.type === 'thinking_delta') {
      // One estimate arrives twice: a cumulative system frame, then the
      // corresponding increment on the raw delta. Compare within each block.
      const t = this.thinking
      const before = Math.max(t.system, t.stream) || t.text
      if (system) {
        if (valid(event.estimated_tokens)) t.system = Math.max(t.system, event.estimated_tokens)
        else if (valid(event.estimated_tokens_delta)) t.system += event.estimated_tokens_delta
      } else if (valid(delta.estimated_tokens)) t.stream += delta.estimated_tokens
      else t.text += estimate(delta.thinking)
      added = (Math.max(t.system, t.stream) || t.text) - before
      if (added > 0) this.inThought = true
    } else if (delta?.type === 'text_delta') added = estimate(delta.text)
    else if (delta?.type === 'input_json_delta') added = estimate(delta.partial_json)
    else if (frame?.type === 'content_block_start') added = estimate(frame.content_block?.text)
    this.partial += added
    if (added > 0) {
      this.lastOutput = now
      if (delta?.type === 'text_delta' || delta?.type === 'input_json_delta') this.inThought = false
    }
  }

  private toolBlock(block: any, now: number) {
    if (isToolUse(block?.type)) {
      // A new call replaces the previous thought. A late receipt must not
      // erase a thought that started while the last parallel call ran.
      this.inThought = false
      if (block.id) this.runningTools.add(block.id)
    } else if (isToolResult(block?.type)) {
      this.runningTools.delete(block.tool_use_id)
      if (this.closed) this.closed = 'tool'
    } else return
    this.lastHeartbeat = now
  }

  heartbeat(now: number) {
    this.lastHeartbeat = now
    this.refresh?.()
  }

  private get lastActivity() {
    return Math.max(this.lastOutput, this.lastHeartbeat)
  }

  private get waitAt() {
    return this.lastActivity + idleMs
  }

  timing(now: number) {
    const quiet = Math.max(0, Math.floor((now - this.lastActivity) / 1000))
    const elapsed = Math.max(0, Math.floor((now - this.started) / 1000))
    const phase = !this.started ? '' : now >= this.waitAt ? 'waiting' : this.inThought ? 'thinking' : ''
    return { quiet, elapsed, phase }
  }

  snapshot() {
    return {
      started: this.started,
      lastOutput: this.lastOutput,
      tokens: this.tokens,
      estimated: this.approximate || (this.exact == null && this.partial > 0),
      lastHeartbeat: this.lastHeartbeat,
    }
  }
}
