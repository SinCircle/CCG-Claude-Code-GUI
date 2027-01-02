import { internalPrompt, isInterruptMarker } from './claude'
import { isThought, isToolResult, isToolUse, mainTurnEvent } from './streamProgress'
import { turnFailed } from './turnFailure'

// Claude Code stores synthetic inputs as meta messages, with a source prefix.
export const continuationText = 'Continue from where you left off.'

function textOf(content: any) {
  return typeof content === 'string'
    ? content.trim()
    : content?.find?.((b: any) => b.type === 'text' && b.text?.trim())?.text.trim() || ''
}

export function isContinuation(event: any) {
  return (
    event.type === 'user' &&
    internalPrompt(event) &&
    textOf(event.message?.content).endsWith(continuationText)
  )
}

// A manual Continue can retry failures or stops. An updater may only resume
// the exact open turn it saw, never a later message, a failure or a user stop.
export function resumableAfterUpdate(events: any[], checkpoint: string) {
  if (!checkpoint || !unfinishedTurn(events)) return false
  let continued = false
  for (let i = events.length - 1; i >= 0; --i) {
    const m = events[i]
    if (!mainTurnEvent(m)) continue
    if (m.type === 'user') {
      const content = m.message?.content
      const text = textOf(content)
      // A manual Continue already superseded stops earlier in this turn.
      if (isContinuation(m)) continued = true
      if (isInterruptMarker(text)) {
        if (!continued) return false
        continue
      }
      if (internalPrompt(m) || /^<task-notification\b/.test(text)) continue
      if (text || content?.some?.((b: any) => b.type === 'image' || b.type === 'document'))
        return m.uuid === checkpoint
    }
    if (continued) continue
    if (
      m.ccgInterrupted ||
      turnFailed(m) ||
      m.type === 'ccg_error' ||
      m.type === 'ccg_exit' ||
      m.type === 'result' ||
      (m.type === 'assistant' && m.message?.stop_reason === 'end_turn')
    )
      return false
  }
  return false
}

// Only inspect the idle main thread. Live sessions have result receipts,
// whereas saved transcripts usually end at the last canonical block.
export function unfinishedTurn(events: any[]) {
  for (let i = events.length - 1; i >= 0; --i) {
    const m = events[i]
    if (!mainTurnEvent(m)) continue
    if (m.ccgInterrupted || m.type === 'ccg_exit' || m.type === 'ccg_error') return true
    if (m.type === 'result') {
      if (turnFailed(m)) return true
      if (m.num_turns === 0 || m.result?.trim?.()) return false
      continue
    }
    if (m.type === 'stream_event') return true
    if (m.type !== 'user' && m.type !== 'assistant') continue
    const content = m.message?.content
    const text = textOf(content)
    if (m.type === 'user') {
      if (isContinuation(m) || isInterruptMarker(text)) return true
      if (internalPrompt(m) || /^<task-notification\b/.test(text)) continue
      if (/^<(local-command-|command-name|command-message)/.test(text)) return false
      if (
        text ||
        content?.some?.((b: any) => isToolResult(b.type) || b.type === 'image' || b.type === 'document')
      )
        return true
      continue
    }
    if (turnFailed(m)) return true
    if (m.message?.model === '<synthetic>') continue
    if (['max_tokens', 'tool_use', 'pause_turn'].includes(m.message?.stop_reason)) return true
    if (content?.some?.((b: any) => isToolUse(b.type))) return true
    if (text) return false
    if (content?.some?.((b: any) => isThought(b.type) || isToolResult(b.type))) return true
  }
  return false
}
