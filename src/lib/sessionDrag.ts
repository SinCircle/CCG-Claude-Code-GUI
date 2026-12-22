import { tick } from 'svelte'
import type { Session } from './claude'
import { isSavedSession } from './historyPreferences'
import { ui } from './session.svelte'
import { currentComposer, dropInto } from './composerDrop'

// WebView2 reserves native drops for the shell. Keep this gesture internal:
// no transcript, title or file path is placed on the OS drag clipboard.
export function dragSession(start: PointerEvent, session: Session) {
  if (!start.isPrimary || start.button || start.pointerType === 'touch' || !isSavedSession(session.id))
    return
  const row = start.currentTarget as HTMLElement
  const target = currentComposer()
  if (!target) return
  const editor = target.querySelector('textarea')
  if (!editor || editor.readOnly || editor.closest('.surface[inert]')) return
  const { pointerId } = start
  const controller = new AbortController()
  const { signal } = controller
  let ghost: HTMLElement | undefined
  let finished = false
  const inside = (e: PointerEvent) => {
    const rect = target.getBoundingClientRect()
    return (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom &&
      !target.inert &&
      !editor.readOnly &&
      !ui.app.panel
    )
  }
  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return
    if (!ghost) {
      if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 6) return
      ghost = document.createElement('div')
      ghost.className = 'session-ghost ellipsis'
      ghost.textContent = session.title
      ghost.ariaHidden = 'true'
      document.body.append(ghost)
      row.addEventListener('click', (event) => event.stopImmediatePropagation(), {
        capture: true,
        signal,
      })
    }
    ghost.style.translate = e.clientX + 14 + 'px ' + (e.clientY + 10) + 'px'
    target.toggleAttribute('data-session-drop', inside(e))
  }
  const finish = (e?: PointerEvent) => {
    if (e && e.pointerId !== pointerId) return
    if (finished) return
    finished = true
    const drop = ghost && e?.type === 'pointerup' && inside(e)
    ghost?.remove()
    target.removeAttribute('data-session-drop')
    if (row.hasPointerCapture(pointerId)) row.releasePointerCapture(pointerId)
    // A captured pointer can dispatch click to the source after pointerup.
    if (ghost) setTimeout(() => controller.abort(), 0)
    else controller.abort()
    if (drop) {
      if (target.closest('.workspace[inert]')) ui.app.setHistoryVisible(false)
      void tick().then(() => dropInto(target, session))
    }
  }
  row.setPointerCapture(pointerId)
  row.addEventListener('pointermove', move, { signal })
  row.addEventListener('pointerup', finish, { signal })
  window.addEventListener('lostpointercapture', finish, { signal })
  window.addEventListener('blur', () => finish(), { signal })
  window.addEventListener(
    'keydown',
    (e) => {
      if (ghost && e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        finish()
      }
    },
    { capture: true, signal },
  )
}
