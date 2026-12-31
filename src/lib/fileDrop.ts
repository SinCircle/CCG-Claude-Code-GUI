import { invoke } from '@tauri-apps/api/core'
import type { DragDropEvent } from '@tauri-apps/api/window'
import { desktop, t, ui } from './session.svelte'
import { currentComposer, dropInto } from './composerDrop'

let exporting = false

function blocked() {
  const { app } = ui
  return (
    exporting ||
    app.booting ||
    app.loading ||
    app.removing ||
    app.rewindPending ||
    app.panel ||
    app.view === 'native' ||
    document.querySelector('dialog[open]')
  )
}

function dragAction(link: HTMLElement) {
  // A pasted image is an atomic text reference. Select it only after
  // crossing the drag threshold, never on the press that opens the viewer.
  if (link.hasAttribute('data-image-ref')) return () => window.getSelection()?.selectAllChildren(link)
  const path = link.dataset.filePath
  // A folder may be identified asynchronously while the mouse is down.
  // All local links own the same gesture, independent of their displayed icon.
  if (!desktop || !path || blocked()) return
  return () => {
    if (blocked() || link.dataset.filePath !== path) return
    exporting = true
    void ui.app.transferFile('drag_file', path).finally(() => {
      exporting = false
    })
  }
}

// Cancelling HTML dragstart lets WebView2 resume text selection mid-drag.
// Own only gestures that start on a reference. A range started in the
// surrounding text can still include the whole link.
export function referenceDrags() {
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  let disarm: (() => void) | undefined
  let dragged: HTMLElement | null = null
  window.addEventListener(
    'pointerdown',
    (event) => {
      disarm?.()
      dragged = null
      if (
        !event.isTrusted ||
        event.pointerType !== 'mouse' ||
        event.button !== 0 ||
        event.shiftKey ||
        !(event.target instanceof Element)
      )
        return
      const link = event.target.closest<HTMLElement>(
        '[data-image-ref], :is(.file-link, .document-path, button[data-zoomable])[data-file-path]',
      )
      if (!link) return
      const drag = dragAction(link)
      if (!drag) return
      // Stop mousedown from placing a text caret or dragging a previous
      // selection. A click without movement still follows the normal route.
      event.preventDefault()
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && selection.containsNode(link, true))
        selection.removeAllRanges()
      const { pointerId, clientX, clientY } = event
      const owner = ui.app
      const gesture = new AbortController()
      const { signal } = gesture
      const finish = () => {
        gesture.abort()
        disarm = undefined
        if (link.hasPointerCapture(pointerId)) link.releasePointerCapture(pointerId)
      }
      disarm = finish
      link.setPointerCapture(pointerId)
      link.addEventListener(
        'pointermove',
        (move) => {
          if (move.pointerId !== pointerId || !move.isTrusted) return
          if (!(move.buttons & 1)) return finish()
          if (Math.max(Math.abs(move.clientX - clientX), Math.abs(move.clientY - clientY)) < 4) return
          // Release pointer capture before the native drag loop takes over.
          finish()
          dragged = link
          if (ui.app === owner && link.isConnected) drag()
        },
        { signal },
      )
      // A streamed reply can replace the pressed node and its capture.
      window.addEventListener('pointerup', finish, { signal })
      window.addEventListener('pointercancel', finish, { signal })
      link.addEventListener('lostpointercapture', finish, { signal })
      window.addEventListener('blur', finish, { signal })
    },
    options,
  )
  // Releasing over the source after a drag must not also open a preview.
  window.addEventListener(
    'click',
    (event) => {
      if (event.detail && event.target instanceof Node && dragged?.contains(event.target)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      dragged = null
    },
    options,
  )
  return () => {
    disarm?.()
    controller.abort()
  }
}

// Tauri reports physical pixels. Hit-test the real element so drawers,
// resizing and DPI changes never turn a workspace drop into navigation.
function zone({ x, y }: { x: number; y: number }) {
  const hit = document.elementFromPoint(x / devicePixelRatio, y / devicePixelRatio)
  if (!hit || hit.closest('[inert]')) return null
  return hit.closest<HTMLElement>('nav.history, .left-actions, .workspace')
}

export function fileDrops() {
  let target: HTMLElement | null = null
  let drag: { paths: string[]; folder?: Promise<boolean> } | undefined
  let highlighted: HTMLElement | undefined
  let revision = 0

  function highlight(node?: HTMLElement) {
    highlighted?.removeAttribute('data-file-drop')
    highlighted = node
    node?.setAttribute('data-file-drop', '')
  }

  return async (event: DragDropEvent) => {
    const next = event.type === 'leave' || blocked() ? null : zone(event.position)
    if (event.type === 'over' && target === next) return
    const version = ++revision
    highlight()
    target = next
    const dropping = event.type === 'drop'
    if (event.type === 'enter') drag = { paths: event.paths }
    const current = drag
    if (dropping || event.type === 'leave') drag = undefined
    const items = dropping ? event.paths : current?.paths
    if (!next || !items?.length) return
    const owner = ui.app
    const project = !next.classList.contains('workspace')
    try {
      if (project && items.length === 1) {
        // Probe at most once per drag, only over a project target. The final
        // native drop can also arrive without an enter event.
        const path = items[0]
        const cached = current?.paths[0] === path ? current.folder : undefined
        const probe = cached ?? invoke<boolean>('is_project_folder', { path })
        if (current && !dropping) current.folder = probe
        const directory = await probe
        if (version !== revision || owner !== ui.app || blocked() || !next.isConnected) return
        if (directory) {
          if (dropping) await owner.openLaunch({ mode: 'new', cwd: path })
          else highlight(next)
          return
        }
      }
      const editor = currentComposer()
      if (editor && !editor.closest('[inert]') && !owner.connectingSend) {
        if (dropping) dropInto(editor, items)
        else highlight(editor)
      } else if (dropping && project && owner.view === 'history') {
        owner.fail(t('请拖入一个项目文件夹', 'Drop a single project folder'))
      }
    } catch (error) {
      if (dropping && owner === ui.app && version === revision) owner.fail(error)
    }
  }
}
