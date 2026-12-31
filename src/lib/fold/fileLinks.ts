import { invoke } from '@tauri-apps/api/core'
import { isDirectoryPath, mediaKind } from '../documentTypes'

const drive = /^[a-z]:[\\/]/i
const explicit = /^(?:\.{1,2}[\\/]|\/(?!\/))/
const extension = /\.[a-z0-9][a-z0-9_+-]{0,19}$/i
export const imageExtension = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i

// A hyphenated title followed by a space (Pre-lab Report.pdf) is not by
// itself a PowerShell command. Match the verb as well as the hyphen.
const shell =
  /^(?:[$>]|PS>|cd|ls|cat|type|echo|dir|git|rg|cp|mv|rm|mkdir|rmdir|rd|md|pushd|popd|del|explorer|tree|start|open|node|npm|pnpm|yarn|pip|python[.\d]*|py|bash|sh|cmd|pwsh|powershell|(?:pdf|xe|lua)?latex|latexmk|pandoc|(?:get|set|add|out|read|write|find|select|test|invoke|import|export|new|remove|copy|move|rename|start|stop|clear|convertto|convertfrom)-[a-z]+)\s+/i

// Keep source positions out of paths used by the filesystem, icons and
// clipboard. A range opens at its first line and retains its full label.
const trailingPosition = /(?::([1-9]\d{0,6})(?::\d{1,7})?|#L([1-9]\d{0,6})(?:-L?\d{1,7})?)$/i
export type FileReference = { path: string; line?: number; suffix?: string }

export function fileReference(raw: string): FileReference | undefined {
  const text = raw.trim()
  const match = trailingPosition.exec(text)
  let destination = match ? text.slice(0, match.index) : text
  if (/^file:\/\/\//i.test(destination)) destination = destination.slice(7)
  try {
    // A literal percent is valid in a filename, alongside URL escapes such as %20.
    destination = decodeURIComponent(destination.replace(/%(?![\da-f]{2})/gi, '%25'))
  } catch {
    return
  }
  if (/^\/[a-z]:[\\/]/i.test(destination)) destination = destination.slice(1)
  const path = localFile(destination)
  if (!path) return
  if (!match) return { path }
  if (isDirectoryPath(path)) return
  return { path, line: Number(match[1] || match[2]), suffix: match[0] }
}

// Tool paths already come from the filesystem. Only Markdown destinations need decoding.
export function localFile(path: string) {
  const absolute = drive.test(path)
  const tail = absolute ? path.slice(2) : path
  if (
    !path ||
    path.length > 2048 ||
    /[\x00-\x1f<>:"|?*]|[\\/]{2}/.test(tail) ||
    /&&|\$\(|;\s|\s(?:--?[\w-]+|[&;])(?:\s|$)|\s+(?:[a-z]:|\.\.?)[\\/]/i.test(path) ||
    /\.(?:exe|bat|cmd|ps1|sh|py|js)\s+\S/i.test(path) ||
    /^(?:\\|@|~|\$)|^[^\\/]*@[^\s]+/.test(path) ||
    shell.test(path)
  )
    return
  if (isDirectoryPath(path)) {
    // Require a local path and a deliberate separator. Bare "a/b" remains
    // ordinary text. The native handler verifies the path on click or drag.
    if (/^\/|^[\w-]+\.[a-z]{2,}[\\/]|[=;\x60]|[\\/]\s|\s[\\/]/i.test(path)) return
    if (/(?:^|[\\/])(?:con|nul|prn|aux|com[0-9]|lpt[0-9])(?:\.[^\\/]*)?[\\/]/i.test(path)) return
    return path
  }
  const name = path.split(/[\\/]/).at(-1)!
  if (!name || name === '.' || name === '..') return
  if (!absolute && !explicit.test(path)) {
    const root = path.split(/[\\/]/, 1)[0]
    if (!extension.test(name)) return
    if (root !== path && /^[\w-]+\.[a-z]{2,}$/i.test(root)) return
  }
  return path
}

// Only consider renderer-owned local file paths. The native reader additionally
// verifies project containment, drive type, reparse points, size and magic bytes.
function safeInlinePath(path: string) {
  return !/^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path) && fileReference(path)?.path === path
}

export function inlineImagePath(path: string) {
  return imageExtension.test(path) && safeInlinePath(path)
}

export function inlineMediaPath(path: string) {
  return !!mediaKind(path) && safeInlinePath(path)
}

export async function projectImage(cwd: string | undefined, path: string) {
  if (!cwd || !inlineImagePath(path)) return
  const src = await invoke<string>('inline_image', { cwd, path })
  if (/^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,/i.test(src)) return src
}
