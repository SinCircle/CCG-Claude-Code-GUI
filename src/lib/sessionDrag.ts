import { tick } from 'svelte'
import { basename, normalize, type Session } from './claude'
import { isSavedSession } from './historyPreferences'
import { ui } from './session.svelte'
import { currentComposer, dragLabel, dropInto } from './composerDrop'
import { isDirectoryPath } from './documentTypes'
import { fileTarget } from './fileInput'

// WebView2 reserves native drops for the shell. Keep this gesture internal:
// no transcript, title or file path is placed on the OS drag clipboard.
function dragRow(
  start: PointerEvent,
  label: string,
  preview: (e: PointerEvent) => (() => void) | undefined,
  clear: () => void,
) {
  if (!start.isPrimary || start.button || start.pointerType === 'touch') return
  const row = start.currentTarget as HTMLElement
  const owner = ui.app
  const { pointerId } = start
  const controller = new AbortController()
  const { signal } = controller
  let ghost: HTMLElement | undefined
  let finished = false
  const valid = () => owner === ui.app && row.isConnected && !row.closest('[inert]') && !owner.panel
  const move = (e: PointerEvent) => {
    if (finished || e.pointerId !== pointerId) return
    if (!valid() || !(e.buttons & 1)) return finish()
    if (!ghost) {
      if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 6) return
      ghost = dragLabel(label)
      row.setAttribute('data-dragging', '')
      row.addEventListener('click', (event) => event.stopImmediatePropagation(), {
        capture: true,
        signal,
      })
    }
    ghost.style.translate = e.clientX + 14 + 'px ' + (e.clientY + 10) + 'px'
    preview(e)
  }
  const finish = (e?: PointerEvent) => {
    if (e && e.pointerId !== pointerId) return
    if (finished) return
    finished = true
    const drop = ghost && e?.type === 'pointerup' && valid() ? preview(e) : undefined
    ghost?.remove()
    row.removeAttribute('data-dragging')
    clear()
    if (row.hasPointerCapture(pointerId)) row.releasePointerCapture(pointerId)
    // A captured pointer can dispatch click to the source after pointerup.
    if (ghost) setTimeout(() => controller.abort(), 0)
    else controller.abort()
    drop?.()
  }
  row.setPointerCapture(pointerId)
  row.addEventListener('pointermove', move, { signal })
  window.addEventListener('pointerup', finish, { signal })
  window.addEventListener('pointercancel', finish, { signal })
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
  return signal
}

export function dragSession(start: PointerEvent, session: Session) {
  if (!isSavedSession(session.id)) return
  const target = currentComposer()
  const editor = target?.querySelector('textarea')
  if (!target || !editor || editor.readOnly || editor.closest('.surface[inert]')) return
  dragRow(
    start,
    session.title,
    (e) => {
      const rect = target.getBoundingClientRect()
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom &&
        !target.inert &&
        !editor.readOnly
      target.toggleAttribute('data-session-drop', inside)
      if (inside)
        return () => {
          if (target.closest('.workspace[inert]')) ui.app.setHistoryVisible(false)
          void tick().then(() => dropInto(target, session))
        }
    },
    () => target.removeAttribute('data-session-drop'),
  )
}

export function dragProject(
  start: PointerEvent,
  cwd: string,
  list: HTMLElement,
  reorder: (from: string, to: string, after: boolean) => void,
) {
  const from = normalize(cwd)
  if (!from) return
  const row = start.currentTarget as HTMLElement
  const composer = currentComposer()
  // The same trailing separator used by @ completions tells both the
  // draft and the transcript to draw a folder, even for a name like a.png.
  const paths = [isDirectoryPath(cwd) ? cwd : cwd + (cwd.includes('\\') ? '\\' : '/')]
  let marker: HTMLElement | undefined
  let editor: HTMLElement | undefined
  let frame = 0
  function clear() {
    cancelAnimationFrame(frame)
    marker?.removeAttribute('data-insert')
    editor?.removeAttribute('data-file-drop')
    marker = editor = undefined
  }
  function preview(e: PointerEvent): (() => void) | undefined {
    clear()
    const { clientX: x, clientY: y } = e
    const hit = document.elementFromPoint(x, y)
    if (!hit) return
    if (list.contains(hit)) {
      const rect = list.getBoundingClientRect()
      const speed = Math.max(0, 40 - (rect.bottom - y)) - Math.max(0, 40 - (y - rect.top))
      if (speed)
        frame = requestAnimationFrame(() => {
          const top = list.scrollTop
          list.scrollTop += speed / 3
          if (top !== list.scrollTop) preview(e)
        })
      // Resolve the gutter against the row at the same height, never
      // against the bottom of a long list.
      const at = hit === list ? document.elementFromPoint(rect.left + rect.width / 2, y) : hit
      const group =
        at === list
          ? list.querySelector<HTMLElement>('.history-page > .project-group:last-of-type')
          : at?.closest<HTMLElement>('.project-group')
      const to = group?.dataset.projectKey
      if (!group || !to || from === to) return
      // Crossing a heading moves the entire folder, including expanded chats.
      const heading = group.querySelector('.folder')!.getBoundingClientRect()
      const down = !!(row.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING)
      const after = y > heading.top + heading.height / 2 + (down ? -4 : 4)
      marker = group
      group.dataset.insert = after ? 'after' : 'before'
      return () => reorder(from, to, after)
    }

    // A folder always uses the ordinary file receiver, including folders
    // with image-like names. An open history drawer covers the main editor.
    const side = hit.closest('.side-chat')
    const target = side
      ? side.querySelector<HTMLElement>('.entry')
      : hit.closest('.workspace, .scrim')
        ? composer
        : null
    if (
      !target ||
      ui.app.loading ||
      ui.app.removing ||
      target.inert ||
      target.closest('.surface[inert]')
    )
      return
    const drawer = target.closest('.workspace[inert]')
    const insert = fileTarget(target, paths)
    if (!insert && (!drawer || !target.querySelector('textarea:enabled:not([readonly])'))) return
    editor = target
    target.setAttribute('data-file-drop', '')
    return () => {
      if (insert) insert()
      else {
        ui.app.setHistoryVisible(false)
        void tick().then(() => {
          if (target === currentComposer()) fileTarget(target, paths)?.()
        })
      }
    }
  }
  return dragRow(start, basename(cwd), preview, clear)
}
