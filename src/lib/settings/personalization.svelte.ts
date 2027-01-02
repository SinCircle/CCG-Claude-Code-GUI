import { parseStyle, template, presets } from './styleFile'
import {
  dataURL,
  packPersona,
  personaPrefix,
  selectedPersona,
  unpackPersona,
  type Library,
} from './persona'
import { syncDesktopMark } from './desktopMark'

export type Appearance = Library & { css: string; picture?: Blob; strength: number }
export const defaults: Appearance = { css: '', strength: 12 }
// Immutable snapshots can go straight into IndexedDB and the undo stack.
class AppearanceState {
  value = $state.raw<Appearance>(defaults)
  persona = $derived(selectedPersona(this.value))
  ready = $state(false)
  failed = $state(false)
  dark = $state(false)
}
export const appearance = new AppearanceState()

// Keep binary data out of the editor. Only encode it at the file boundary.
function record(next?: Appearance) {
  return new Promise<Appearance>((resolve, reject) => {
    const request = indexedDB.open('ccg-appearance', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('themes')
    request.onerror = () => reject(Error('storage'))
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('themes', next ? 'readwrite' : 'readonly')
      const store = tx.objectStore('themes')
      const op = next ? store.put(next, 'current') : store.get('current')
      tx.oncomplete = () => resolve(next ?? op.result ?? defaults)
      tx.onabort = () => reject(Error('storage'))
      db.close()
    }
  })
}

let active: CSSStyleSheet | undefined
let imageURL = ''
let picture: Blob | undefined
let revision = 0
function apply(value: Appearance) {
  const parsed = value.css ? parseStyle(value.css) : undefined
  // Match scoped component rules, while preserving light/dark precedence.
  for (const rule of parsed?.rules ?? []) {
    rule.selectorText = (rule.selectorText.startsWith(':root') ? ':root' : ':root ') + rule.selectorText
  }
  const sheet = parsed?.sheet
  const root = document.documentElement
  const sheets = document.adoptedStyleSheets.filter((s) => s !== active)
  if (sheet) sheets.push(sheet)
  document.adoptedStyleSheets = sheets
  active = sheet
  if (value.picture !== picture) {
    if (imageURL) URL.revokeObjectURL(imageURL)
    picture = value.picture
    imageURL = picture ? URL.createObjectURL(picture) : ''
    if (imageURL) root.style.setProperty('--ccg-image', 'url("' + imageURL + '")')
    else root.style.removeProperty('--ccg-image')
  }
  root.toggleAttribute('data-wallpaper', !!imageURL)
  root.style.setProperty('--ccg-veil', 100 - value.strength + '%')
  root.dataset.appearance = String(++revision)
  const next = selectedPersona(value)
  if (appearance.persona.still !== next.still) syncDesktopMark(next.still)
  appearance.value = value
}

export function loadAppearance() {
  let disposed = false
  void record()
    .then((value) => {
      if (!disposed) apply(value)
    })
    .catch(() => {
      appearance.failed = true
    })
    .finally(() => {
      appearance.ready = true
    })
  return () => {
    disposed = true
    if (imageURL) URL.revokeObjectURL(imageURL)
    imageURL = ''
    picture = undefined
    if (active) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== active)
  }
}

export async function storeAppearance(value: Appearance) {
  if (value.css) parseStyle(value.css)
  const saved = await record(value)
  apply(saved)
  appearance.failed = false
}

export async function checkImage(file: Blob) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 8 * 1024 * 1024) throw Error('picture')
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const prefix = String.fromCharCode(...bytes)
  const mime = prefix.startsWith('\x89PNG\r\n\x1a\n')
    ? 'image/png'
    : prefix.startsWith('\xff\xd8\xff')
      ? 'image/jpeg'
      : prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP'
        ? 'image/webp'
        : ''
  if (file.type !== mime) throw Error('picture')
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error('picture')
  })
  const pixels = bitmap.width * bitmap.height
  bitmap.close()
  if (pixels > 25_000_000) throw Error('picture')
}

export async function packStyle(value: Appearance) {
  const css = value.css || template.replace('My theme', 'Default')
  const { picture, strength } = value
  let text = css.trimEnd() + '\n'
  if (picture) {
    text +=
      '\n:root {\n  --ccg-opacity: ' +
      strength +
      '%;\n  --ccg-image: url("' +
      (await dataURL(picture)) +
      '");\n}\n'
  }
  return text + '\n' + (await packPersona(value)) + '\n'
}

// Read the optional final wallpaper rule separately, before validating the
// small hand-authored sheet. No data URL is ever added to the live CSSOM.
export async function unpackStyle(file: File, library: Library = {}): Promise<Appearance> {
  if (!file.name.toLowerCase().endsWith('.ccg.css')) throw Error('style_extension')
  if (file.size > 24 * 1024 * 1024) throw Error('size')
  let text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).trimEnd()
  const marker = text.indexOf('/* @ccg-persona')
  let selection: Library = { persona: library.persona, groups: library.groups }
  if (marker >= 0) {
    if (!text.startsWith(personaPrefix, marker) || text.indexOf('*/', marker) !== text.length - 2)
      throw Error('persona_image')
    selection = await unpackPersona(text.slice(marker + personaPrefix.length, -2), library.groups ?? [])
    text = text.slice(0, marker)
  }
  const start = text.lastIndexOf(':root')
  const tail = text.slice(start)
  const embedded =
    /^:root\s*\{\s*--ccg-opacity\s*:\s*(\d{1,2})%\s*;\s*--ccg-image\s*:\s*url\("data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})"\)\s*;\s*}\s*$/.exec(
      tail,
    )
  const raw = (embedded ? text.slice(0, start) : text).trim() + '\n'
  parseStyle(raw)
  const css =
    raw === template.replace('My theme', 'Default')
      ? ''
      : (presets.find((p) => p.css.trim() === raw.trim())?.css ?? raw)
  if (!embedded) return { ...defaults, css, ...selection }
  const [, percent, mime, encoded] = embedded
  const strength = Number(percent)
  if (strength < 3 || strength > 40 || encoded.length % 4) throw Error('picture')
  let bytes: string
  try {
    bytes = atob(encoded)
  } catch {
    throw Error('picture')
  }
  const data = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i)
  const picture = new Blob([data], { type: mime })
  await checkImage(picture)
  return { css, picture, strength, ...selection }
}
