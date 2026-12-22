import { invoke } from '@tauri-apps/api/core'
import type { DragDropEvent } from '@tauri-apps/api/window'
import { t, ui } from './session.svelte'
import { currentComposer, dropInto } from './composerDrop'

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
