import { TokenMotion } from './tokenMotion'

export const idleSeconds = 10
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
  readonly counter = new TokenMotion()
  private started = 0
  private lastOutput = 0
  private lastHeartbeat = 0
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
  private closed = false

  reset(now: number) {
    this.started = this.lastOutput = now
    this.lastHeartbeat = this.complete = this.partial = this.confirmed = 0
    this.approximate = this.estimatedPrefix = this.streaming = this.closed = false
    this.exact = undefined
    this.thinking = thought()
    this.messages.clear()
    this.recent.clear()
    this.counter.reset()
  }

  private finish() {
    this.complete += this.exact ?? Math.ceil(this.partial)
    this.approximate ||= this.exact == null && this.partial > 0
    this.partial = 0
    this.exact = undefined
    this.thinking = thought()
    this.streaming = false
    this.closed = true
  }

  consume(event: any, now: number) {
    const before = this.tokens
    this.record(event, now)
    if (this.tokens !== before) this.counter.set(this.tokens, performance.now())
  }

  private get tokens() {
    return this.complete + (this.exact ?? Math.ceil(this.partial))
  }

  private record(event: any, now: number) {
    if (!mainTurnEvent(event)) return
    if (event.uuid) {
      if (this.recent.has(event.uuid)) return
      if (this.recent.size >= 512) this.recent.delete(this.recent.values().next().value!)
      this.recent.add(event.uuid)
    }
    // A fresh request after a long tool or compaction gets its own idle
    // interval. These signals are progress, not generated tokens.
    if (
      event.type === 'tool_progress' ||
      (event.type === 'system' &&
        (event.subtype === 'status' || event.subtype === 'compact_boundary')) ||
      (event.type === 'user' &&
        Array.isArray(event.message?.content) &&
        event.message.content.some((block: any) => block?.type === 'tool_result'))
    ) {
      this.heartbeat(now)
      return
    }
    if (event.type === 'result') {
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
    const frame = event.type === 'stream_event' ? event.event : null
    const system = event.type === 'system' && event.subtype === 'thinking_tokens'
    if (frame?.type === 'message_start') {
      const id = frame.message?.id
      if (id && this.messages.has(id)) return
      this.finish()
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
      if (id && !this.messages.has(id) && valid(output) && output) {
        this.messages.add(id)
        this.complete += output
        this.lastOutput = now
      }
      return
    }
    if (this.closed || (!frame && !system)) return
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
    if (frame?.type === 'content_block_start') this.thinking = thought()
    const delta = frame?.delta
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
    } else if (delta?.type === 'text_delta') added = estimate(delta.text)
    else if (delta?.type === 'input_json_delta') added = estimate(delta.partial_json)
    else if (frame?.type === 'content_block_start') added = estimate(frame.content_block?.text)
    this.partial += added
    if (added > 0) this.lastOutput = now
  }

  heartbeat(now: number) {
    this.lastHeartbeat = now
  }

  timing(now: number, suppressIdle = false) {
    const last = Math.max(this.lastOutput, this.lastHeartbeat)
    const quiet = suppressIdle ? 0 : Math.max(0, Math.floor((now - last) / 1000))
    // Compare the origins, never two rounded clocks. With a subsecond offset
    // the rounded values would alternate between equal and one second apart.
    const redundant = quiet >= idleSeconds && last - this.started < 1000
    const elapsed = redundant ? 0 : Math.max(0, Math.floor((now - this.started) / 1000))
    return { quiet, elapsed }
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
