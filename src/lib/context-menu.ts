import { invoke, isTauri } from '@tauri-apps/api/core'
import { pasteFiles } from './fileInput'

// Prefer opening beside the pointer. Flip before clamping so a short menu
// near an edge doesn't land under the pointer.
export function menuAxis(point: number, size: number, viewport: number) {
  const margin = 7
  const limit = viewport - size - margin
  const ideal = point <= limit ? point : point - size >= margin ? point - size : limit
  return Math.max(margin, Math.min(ideal, limit))
}

export function menuIndex(items: readonly { disabled?: boolean }[], current: number, key: string) {
  const direction = key === 'ArrowUp' || key === 'End' ? -1 : 1
  let index = current < 0 || key === 'Home' || key === 'End' ? (direction > 0 ? -1 : 0) : current
  for (let i = 0; i < items.length; ++i) {
    index = (index + direction + items.length) % items.length
    if (!items[index].disabled) return index
  }
  return -1
}

async function imageCanvas(source: HTMLImageElement | HTMLCanvasElement) {
  if (source instanceof HTMLCanvasElement) return source
  await source.decode()
  const canvas = document.createElement('canvas')
  canvas.width = source.naturalWidth
  canvas.height = source.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image canvas unavailable')
  context.drawImage(source, 0, 0)
  return canvas
}

function encode(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.type === type && blob.size) resolve(blob)
        else reject(new Error('Cannot encode ' + type))
      },
      type,
      quality,
    )
  })
}

export function copyImage(source: HTMLImageElement | HTMLCanvasElement) {
  // Start the clipboard write during the user gesture, even if decoding is slow.
  const png = imageCanvas(source).then((canvas) => encode(canvas, 'image/png'))
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}

// Preserve text resolution first. Only very long or photo-heavy replies need
// resampling. Always resize from the original pixels, never a decoded JPEG.
const replyLimit = 2 * 1024 * 1024
async function replyJpeg(canvas: HTMLCanvasElement) {
  let blob = await encode(canvas, 'image/jpeg', 0.82)
  if (blob.size <= replyLimit) return blob
  const scaled = document.createElement('canvas')
  let scale = 1
  while (blob.size > replyLimit) {
    scale *= 0.9 * Math.sqrt(replyLimit / blob.size)
    scaled.width = Math.max(1, Math.floor(canvas.width * scale))
    scaled.height = Math.max(1, Math.floor(canvas.height * scale))
    const ctx = scaled.getContext('2d')
    if (!ctx) throw new Error('Image canvas unavailable')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(canvas, 0, 0, scaled.width, scaled.height)
    blob = await encode(scaled, 'image/jpeg', 0.8)
  }
  return blob
}

export async function copyReplyImage(source: Promise<HTMLImageElement>) {
  const canvas = source.then(imageCanvas)
  if (isTauri()) {
    const jpeg = await replyJpeg(await canvas)
    return invoke<void>('copy_reply_jpeg', new Uint8Array(await jpeg.arrayBuffer()))
  }
  // Web previews can expose the original as a custom format in Chromium.
  if (ClipboardItem.supports?.('image/jpeg'))
    return navigator.clipboard.write([new ClipboardItem({ 'image/jpeg': canvas.then(replyJpeg) })])
  const formats: Record<string, Promise<Blob>> = {
    'image/png': canvas.then((c) => encode(c, 'image/png')),
  }
  if (ClipboardItem.supports?.('web image/jpeg')) formats['web image/jpeg'] = canvas.then(replyJpeg)
  return navigator.clipboard.write([new ClipboardItem(formats)])
}

type Field = HTMLTextAreaElement | HTMLInputElement

export function textField(target: Element) {
  const field = target.closest<Field>('input,textarea')
  return field && !field.disabled && field.selectionStart !== null ? field : null
}

function insert(field: Field, text: string) {
  // WebView2 tracks these commands in the same undo stack as typing. Use
  // setRangeText only when the engine declines the command.
  if (document.execCommand(text ? 'insertText' : 'delete', false, text)) return
  field.setRangeText(text, field.selectionStart!, field.selectionEnd!, 'end')
  field.dispatchEvent(
    new InputEvent('input', {
      inputType: text ? 'insertFromPaste' : 'deleteByCut',
      data: text || null,
      bubbles: true,
    }),
  )
}

// Only inspect the clipboard in direct response to a paste action.
async function readClipboard(images: boolean) {
  const data = new DataTransfer()
  if (images && navigator.clipboard.read) {
    const items = await navigator.clipboard.read()
    for (const item of items) {
      const type = item.types.find((t) => /^image\/(png|jpeg|webp|gif)$/.test(t))
      if (type) {
        const blob = await item.getType(type)
        data.items.add(new File([blob], 'image.' + type.slice(6), { type }))
      }
    }
    if (data.files.length) return data
    const text = items.find((item) => item.types.includes('text/plain'))
    if (text) data.setData('text/plain', await (await text.getType('text/plain')).text())
  } else data.setData('text/plain', await navigator.clipboard.readText())
  return data
}

export function editingActions(field: Field, terminal: boolean) {
  const { value, selectionStart: start, selectionEnd: end, selectionDirection: direction } = field
  const selection = field.type === 'password' ? '' : value.slice(start!, end!)
  const valid = () => field.isConnected && !field.disabled && field.value === value
  function restore() {
    if (!valid()) return
    field.focus({ preventScroll: true })
    field.setSelectionRange(start!, end!, direction ?? undefined)
  }
  function ready() {
    return (
      valid() &&
      !field.readOnly &&
      field === document.activeElement &&
      field.selectionStart === start &&
      field.selectionEnd === end
    )
  }
  return {
    restore,
    selection,
    async cut() {
      if (!ready() || !selection) return
      if (document.execCommand('cut')) return
      await navigator.clipboard.writeText(selection)
      if (ready()) insert(field, '')
    },
    async paste() {
      if (!ready()) return
      if (await pasteFiles(field)) return
      if (!ready()) return
      let data: DataTransfer
      try {
        data = await readClipboard(!!field.closest('.composer'))
      } catch (error) {
        if (ready() && document.execCommand('paste')) return
        throw error
      }
      if (!ready()) return
      const text = data.getData('text/plain')
      if (!text && !data.files.length) return
      // Composer handles images and xterm handles its own bracketed paste.
      const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
      if (field.dispatchEvent(event) && !terminal && text) insert(field, text)
    },
  }
}
