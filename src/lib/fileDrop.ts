import { invoke } from '@tauri-apps/api/core'
import type { DragDropEvent } from '@tauri-apps/api/window'
import { desktop, t, ui } from './session.svelte'
import { basename, type Attachment } from './claude'
import { currentComposer, dragLabel, dropInto } from './composerDrop'
import { fileTarget } from './fileInput'
import { imageFilePath, zoomImage } from './inlineImages'

let exporting = false

function blocked() {
  const { app } = ui
  return (
    app.booting ||
    app.loading ||
    app.removing ||
    app.rewindPending ||
    app.panel ||
    app.view === 'native' ||
    document.querySelector('dialog[open]')
  )
}

function referenceItem(link: HTMLElement): string[] | Attachment | undefined {
  const image = zoomImage(link)
  const path = link.dataset.filePath || (image && imageFilePath(image))
  if (path) return [path]
  // A pasted screenshot has no path. Reuse the actual attachment, never
  // invent a file name for the CLI or pass the bitmap to the shell.
  if (image && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(image.src))
    return { name: image.alt || 'image', data: image.src }
}

function editorAt(x: number, y: number) {
  const editor = document.elementFromPoint(x, y)?.closest<HTMLElement>('.composer, .side-chat .entry')
  if (editor && (editor.matches('.entry') || editor === currentComposer())) return editor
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
        '[data-image-ref], :is(.file-link, .document-path)[data-file-path], button[data-zoomable]',
      )
      if (!link || exporting || blocked() || link.closest('[inert], .previews')) return
      const item = referenceItem(link)
      if (!item && !link.hasAttribute('data-image-ref')) return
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
      let label: HTMLElement | undefined
      let target: HTMLElement | undefined
      const finish = () => {
        gesture.abort()
        disarm = undefined
        label?.remove()
        target?.removeAttribute('data-file-drop')
        if (link.hasPointerCapture(pointerId)) link.releasePointerCapture(pointerId)
      }
      disarm = finish
      link.setPointerCapture(pointerId)
      link.addEventListener(
        'pointermove',
        (move) => {
          if (move.pointerId !== pointerId || !move.isTrusted) return
          if (!(move.buttons & 1) || ui.app !== owner || !link.isConnected || blocked()) return finish()
          const { clientX: x, clientY: y } = move
          if (!label && Math.max(Math.abs(x - clientX), Math.abs(y - clientY)) < 4) return
          dragged = link
          if (!item) return
          // Keep in-window gestures in the WebView. Windows takes ownership
          // only at the edge, and a drag back in uses the ordinary drop route.
          if (
            desktop &&
            Array.isArray(item) &&
            (x <= 0 || y <= 0 || x >= innerWidth - 1 || y >= innerHeight - 1)
          ) {
            finish()
            exporting = true
            void owner.transferFile('drag_file', item[0]).finally(() => {
              exporting = false
            })
            return
          }
          label ??= dragLabel(Array.isArray(item) ? basename(item[0]) : item.name)
          label.style.translate = x + 14 + 'px ' + (y + 10) + 'px'
          const editor = editorAt(x, y)
          if (target !== editor) {
            target?.removeAttribute('data-file-drop')
            target = editor && fileTarget(editor, item) ? editor : undefined
            target?.setAttribute('data-file-drop', '')
          }
        },
        { signal },
      )
      // A streamed reply can replace the pressed node and its capture.
      window.addEventListener(
        'pointerup',
        (up) => {
          if (up.pointerId !== pointerId) return
          finish()
          if (dragged !== link || owner !== ui.app || !link.isConnected || blocked()) return
          const editor = editorAt(up.clientX, up.clientY)
          if (editor && item) fileTarget(editor, item)?.()
          else if (link.hasAttribute('data-image-ref')) selection?.selectAllChildren(link)
        },
        { signal },
      )
      window.addEventListener(
        'keydown',
        (key) => {
          if (dragged === link && key.key === 'Escape') {
            key.preventDefault()
            key.stopImmediatePropagation()
            finish()
          }
        },
        { capture: true, signal },
      )
      window.addEventListener('pointercancel', finish, { signal })
      window.addEventListener('lostpointercapture', finish, { signal })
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
  return hit.closest<HTMLElement>('nav.history, .left-actions, .side-chat .entry, .workspace')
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
    const project = next.matches('nav.history, .left-actions')
    try {
      if (next.matches('.entry')) {
        const insert = fileTarget(next, items)
        if (dropping) insert?.()
        else if (insert) highlight(next)
        return
      }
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
