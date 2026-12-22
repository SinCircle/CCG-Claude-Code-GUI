import preview from './document-extensions.txt?raw'
import external from './external-extensions.txt?raw'

// Unknown extensions can still contain text or images. Only the two lists
// below may launch an association. Rust checks them again before launching.
const nativeOnly = new Set(external.trim().split(/\s+/))
const associated = new Set([...nativeOnly, ...preview.trim().split(/\s+/)])

export function extension(path: string) {
  return /[^\\/]\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? ''
}

export function opensExternally(path: string) {
  return nativeOnly.has(extension(path))
}

export function canOpenDocument(path: string) {
  return associated.has(extension(path))
}

export function isDirectoryPath(path: string) {
  return /[\\/]$/.test(path)
}

export type Preview = {
  path: string
  kind: 'text' | 'image' | 'pdf' | 'large' | 'directory' | 'binary'
  content: string
}

export function documentAction(path: string, kind?: Preview['kind']) {
  if (kind === 'directory' || isDirectoryPath(path)) return 'directory'
  if (opensExternally(path)) return 'open'
  if (kind === 'binary' || kind === 'large') return canOpenDocument(path) ? 'open' : 'reveal'
  return 'preview'
}
