import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Attachment } from './claude'
import { fileMention } from './mentions'

type Receiver = {
  insert: (text: string) => void
  images?: (files: File[]) => void
  reuseImage?: (image: Attachment) => void
  failed: (reason: unknown) => void
}

const receivers = new WeakMap<Element, Receiver>()

function writable(area: HTMLTextAreaElement) {
  return area.isConnected && !area.readOnly && !area.disabled && !area.closest('[inert]')
}

function insertPaths(area: HTMLTextAreaElement, paths: string[]) {
  if (!writable(area) || !paths.length) return
  receivers.get(area)?.insert([...new Set(paths)].map(fileMention).join(' '))
}

export function fileTarget(node: HTMLElement, item: string[] | Attachment) {
  const area = node.querySelector('textarea')
  if (!area || !writable(area)) return
  const receiver = receivers.get(area)
  if (!receiver || (!Array.isArray(item) && !receiver.reuseImage)) return
  return () => {
    if (!writable(area) || receivers.get(area) !== receiver) return
    area.focus({ preventScroll: true })
    if (Array.isArray(item)) insertPaths(area, item)
    else receiver.reuseImage?.(item)
  }
}

// WebView2 strips shell paths and can turn clipboard bitmaps into PNG.
// Read the native payload only while pasting into a registered chat editor.
export async function pasteFiles(field: Element) {
  const receiver = receivers.get(field)
  if (!receiver || !(field instanceof HTMLTextAreaElement) || !isTauri() || !writable(field))
    return false
  const { value, selectionStart, selectionEnd } = field
  const data = await invoke<string[] | ArrayBuffer>('clipboard_files')
  // Treat a stale request as handled, so the caller cannot fall back to
  // pasting text or a bitmap into a different selection.
  if (
    receivers.get(field) !== receiver ||
    field !== document.activeElement ||
    !writable(field) ||
    field.value !== value ||
    field.selectionStart !== selectionStart ||
    field.selectionEnd !== selectionEnd
  )
    return true
  if (data instanceof ArrayBuffer) {
    if (!receiver.images) return false
    receiver.images([new File([data], 'image.jpg', { type: 'image/jpeg' })])
    return true
  }
  if (!data?.length) return false
  insertPaths(field, data)
  return true
}

export function fileInput(area: HTMLTextAreaElement, receiver: Receiver) {
  receivers.set(area, receiver)
  const controller = new AbortController()
  const { signal } = controller
  let fallback: number | undefined
  const cancel = () => window.clearTimeout(fallback)
  area.addEventListener('blur', cancel, { signal })
  area.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || !isTauri() || e.isComposing || e.altKey || !writable(area)) return
      const paste = e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'v'
      if (!paste && !(e.shiftKey && !e.ctrlKey && e.key === 'Insert')) return
      // Some shell selections (notably folders) have no web paste event.
      cancel()
      fallback = window.setTimeout(() => {
        if (!e.defaultPrevented && document.activeElement === area)
          void pasteFiles(area).catch(receiver.failed)
      }, 0)
    },
    { signal },
  )
  area.addEventListener(
    'paste',
    (event) => {
      cancel()
      const data = event.clipboardData
      if (event.defaultPrevented || !data || !writable(area)) return
      if (
        !data.files.length &&
        !data.types.includes('Files') &&
        (data.getData('text/plain') || data.getData('text/uri-list'))
      )
        return
      const files = [...data.files]
      const images = files.filter((file) => /^image\/(png|jpeg|webp|gif)$/.test(file.type))
      const native = event.isTrusted && isTauri()
      if (!native && !images.length) return
      event.preventDefault()
      const attach = () => {
        if (images.length && writable(area)) receiver.images?.(images)
      }
      if (native)
        void pasteFiles(area)
          .then((pasted) => !pasted && attach())
          .catch(receiver.failed)
      else attach()
    },
    { capture: true, signal },
  )
  return {
    destroy() {
      cancel()
      receivers.delete(area)
      controller.abort()
    },
  }
}
