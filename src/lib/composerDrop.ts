import type { Quote } from './referenceTokens'
import type { Session } from './claude'
import { ui } from './session.svelte'

export type ComposerItem = string[] | Session | Quote
const name = 'ccg-composer-drop'

export function dragLabel(text: string) {
  const label = document.createElement('div')
  label.className = 'session-ghost ellipsis'
  label.textContent = text
  label.ariaHidden = 'true'
  document.body.append(label)
  return label
}

// Bind the receiver to the mounted composer, so a workspace change never
// delivers a late drop to another chat.
export function composerDrop(node: HTMLElement, receive: (item: ComposerItem) => void) {
  node.dataset.workspace = String(ui.app.key)
  const handle = (event: Event) => receive((event as CustomEvent<ComposerItem>).detail)
  node.addEventListener(name, handle)
  return { destroy: () => node.removeEventListener(name, handle) }
}

export function currentComposer() {
  return document.querySelector<HTMLElement>('.composer[data-workspace="' + ui.app.key + '"]')
}

export function dropInto(node: HTMLElement, detail: ComposerItem) {
  if (currentComposer() !== node || node.closest('[inert]')) return
  node.dispatchEvent(new CustomEvent(name, { detail }))
}
