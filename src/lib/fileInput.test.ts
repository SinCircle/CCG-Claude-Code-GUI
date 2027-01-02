import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { fileInput } from './fileInput'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))

// Reproduce WebView2's trusted key/paste sequence without touching the
// machine clipboard. A shell folder may produce only the keydown.
function setup(paths: string[] | ArrayBuffer) {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  const handlers = new Map<string, (event: object) => void>()
  class Area {
    isConnected = true
    value = 'draft'
    selectionStart = 5
    selectionEnd = 5
    closest() {
      return null
    }
    addEventListener(name: string, fn: (event: object) => void) {
      handlers.set(name, fn)
    }
  }
  const area = new Area()
  vi.stubGlobal('HTMLTextAreaElement', Area)
  vi.stubGlobal('document', { activeElement: area })
  const insert = vi.fn()
  const images = vi.fn()
  vi.mocked(invoke).mockResolvedValue(paths)
  const action = fileInput(area as unknown as HTMLTextAreaElement, { insert, images, failed: vi.fn() })
  const key = (shift = false) =>
    handlers.get('keydown')!({
      isTrusted: true,
      ctrlKey: !shift,
      shiftKey: shift,
      key: shift ? 'Insert' : 'v',
    })
  const paste = (text: string, files: File[] = []) => {
    const preventDefault = vi.fn()
    handlers.get('paste')!({
      isTrusted: true,
      clipboardData: { types: files.length ? ['Files'] : ['text/plain'], files, getData: () => text },
      preventDefault,
    })
    return preventDefault
  }
  return { area, action, key, paste, insert, images }
}

afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('accepts a folder without a DOM paste event and cancels a pending read on unmount', async () => {
  const { key, insert, action } = setup(['D:\\资料'])
  key()
  await vi.runAllTimersAsync()
  expect(insert).toHaveBeenCalledWith('@"D:\\资料"')
  key(true)
  action.destroy()
  await vi.runAllTimersAsync()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('clipboard_files')
})

it('inserts paths once in shell order, even when the browser also offers a bitmap', async () => {
  const { key, paste, insert, images } = setup(['C:\\1.png', 'C:\\a b.pdf', 'C:\\1.png'])
  key(true)
  const handled = paste('', [new File([], '1.png', { type: 'image/png' })])
  await vi.runAllTimersAsync()
  expect(handled).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledOnce()
  expect(insert).toHaveBeenCalledExactlyOnceWith('@"C:\\1.png" @"C:\\a b.pdf"')
  expect(images).not.toHaveBeenCalled()
})

it('leaves plain text to the editor and screenshots to the image handler', async () => {
  const { key, paste, insert, images } = setup([])
  key()
  const handled = paste('普通文字')
  await vi.runAllTimersAsync()
  expect(handled).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
  const screenshot = new File([], 'image.png', { type: 'image/png' })
  key()
  paste('', [screenshot])
  await vi.runAllTimersAsync()
  expect(images).toHaveBeenCalledExactlyOnceWith([screenshot])
  expect(insert).not.toHaveBeenCalled()
})

it('discards an outstanding paste after the caret moves', async () => {
  const { area, paste, insert } = setup(['C:\\notes.md'])
  paste('')
  area.selectionStart = 0
  await vi.runAllTimersAsync()
  expect(insert).not.toHaveBeenCalled()
})

it('keeps the original reply JPEG instead of the bitmap converted by WebView2', async () => {
  const jpeg = Uint8Array.of(255, 216, 255, 217)
  const { key, paste, insert, images } = setup(jpeg.buffer)
  key()
  paste('', [new File([], 'image.png', { type: 'image/png' })])
  await vi.runAllTimersAsync()
  expect(images).toHaveBeenCalledTimes(1)
  const [file] = images.mock.calls[0][0] as File[]
  expect(file.name).toBe('image.jpg')
  expect(file.type).toBe('image/jpeg')
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(jpeg)
  expect(insert).not.toHaveBeenCalled()
})
