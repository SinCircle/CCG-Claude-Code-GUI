import { internalPrompt } from './claude'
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
      if (isContinuation(m) || /^\[Request interrupted by user(?: for tool use)?\]$/i.test(text))
        return true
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
