import { commandText, internalPrompt, type Prompt } from './claude'

// Dialogs, the history drawer and the side panel own their own shortcuts.
export function mainShortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return false
  const target = e.target instanceof Element ? e.target : null
  if (
    target?.closest(
      'dialog,aside,.history,.history-button,.side-button,.expand-panel,[data-side],.context-menu,[contenteditable=true]',
    )
  )
    return false
  if (target?.matches('input,textarea,select') && !target.closest('.dock')) return false
  return !document.querySelector('.layout.withHistory.overlay')
}

export function interruptKey(e: KeyboardEvent) {
  if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.key.toLowerCase() !== 'c') return false
  const field = e.target
  if (
    (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
    field.selectionStart !== field.selectionEnd
  )
    return false
  return window.getSelection()?.isCollapsed !== false
}

export function plainEscape(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
) {
  return e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey
}

function promptText(event: any): string {
  if (event.parent_tool_use_id || internalPrompt(event) || event.isReplay) return ''
  const data =
    event.type === 'user'
      ? event.message?.content
      : event.type === 'attachment' &&
          event.attachment?.type === 'queued_command' &&
          event.attachment.commandMode === 'prompt'
        ? event.attachment.prompt
        : null
  const text =
    typeof data === 'string'
      ? data
      : Array.isArray(data)
        ? data
            .filter((block) => block?.type === 'text' && typeof block.text === 'string')
            .map((b) => b.text)
            .join('\n')
        : ''
  const trimmed = text.trim()
  if (
    !trimmed ||
    /^(?:<(?:task-notification|local-command-|system-reminder|ide_)|This session is being continued from a previous conversation|\[Request interrupted by user(?: for tool use)?\]$)/i.test(
      trimmed,
    )
  )
    return ''
  return commandText(text)
}

// An approval or a rewind remounts the composer. Keep cleared drafts tied
// to their workspace, without retaining closed workspaces or their images.
const cleared = new WeakMap<object, Prompt>()

// Recall full text, never a truncated checkpoint title. Keep attachments
// only for unsent drafts, not for unrelated earlier messages.
export class PromptRecall {
  private entries?: Prompt[]
  private index = 0

  constructor(private readonly workspace: object) {}

  get active() {
    return this.index > 0
  }

  reset(forgetCleared = false) {
    this.entries = undefined
    this.index = 0
    if (forgetCleared) cleared.delete(this.workspace)
  }

  remember(draft: Prompt) {
    this.reset()
    cleared.set(this.workspace, draft)
  }

  move(direction: 'up' | 'down', draft: Prompt, events: readonly any[]): Prompt | undefined {
    if (!this.entries) {
      if (direction === 'down') return
      this.entries = [draft]
      const previous = cleared.get(this.workspace)
      if (previous) this.entries.push(previous)
      const seen = new Set<string>()
      for (let i = events.length - 1; i >= 0; i--) {
        const event = events[i]
        if (!event || (event.type !== 'user' && event.type !== 'attachment')) continue
        const text = promptText(event)
        const id = event.attachment?.source_uuid || event.uuid
        if (!text || (id && seen.has(id))) continue
        if (id) seen.add(id)
        const last = this.entries.at(-1)!
        if (!last.files.length && last.text === text) continue
        this.entries.push({ text, files: [] })
      }
    }
    const next = this.index + (direction === 'up' ? 1 : -1)
    const value = this.entries[next]
    if (!value) {
      if (!this.index) this.reset()
      return
    }
    this.index = next
    if (!next) this.reset()
    return value
  }
}
