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

async function encodePNG(source: HTMLImageElement | HTMLCanvasElement) {
  const canvas = source instanceof HTMLCanvasElement ? source : document.createElement('canvas')
  if (source instanceof HTMLImageElement) {
    if (!source.complete) await source.decode()
    canvas.width = source.naturalWidth
    canvas.height = source.naturalHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image canvas unavailable')
    context.drawImage(source, 0, 0)
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Cannot encode PNG'))), 'image/png')
  })
}

export function copyImage(source: HTMLImageElement | HTMLCanvasElement) {
  // Start the clipboard write during the user gesture, even if decoding is slow.
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': encodePNG(source) })])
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
