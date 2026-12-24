import { invoke } from '@tauri-apps/api/core'
import { isDirectoryPath, opensExternally } from '../documentTypes'

const drive = /^[a-z]:[\\/]/i
const explicit = /^(?:\.{1,2}[\\/]|\/(?!\/))/
const extension = /\.[a-z0-9][a-z0-9_+-]{0,19}$/i
export const imageExtension = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i
// Without a directory or an explicit Markdown destination, a dot alone
// could be a version, host name or property access. Recognize common files.
const documentExtension =
  /\.(?:pdf|tex|bib|typ|txt|md|markdown|jsonl?|ya?ml|toml|xml|css|py|tsx?|jsx?|mjs|cjs|svelte|rs|cpp|hpp|java|ps1|sql|bin|dat|iso|dll)$/i
function bareFile(name: string) {
  if (imageExtension.test(name)) return true
  return (
    (documentExtension.test(name) || opensExternally(name)) &&
    /^[\p{L}\p{N}_\[（(【《][\p{L}\p{M}\p{N}\p{Pd}_.+ ()（）【】\[\]《》：·]{1,254}$/u.test(name) &&
    !/^(?:node|next|vue|react|express|three|nuxt)\.js$/i.test(name)
  )
}
// A hyphenated title followed by a space (Pre-lab Report.pdf) is not by
// itself a PowerShell command. Match the verb as well as the hyphen.
const shell =
  /^(?:[$>]|PS>|cd|ls|cat|type|echo|dir|git|rg|cp|mv|rm|mkdir|rmdir|rd|md|pushd|popd|del|explorer|tree|start|open|node|npm|pnpm|yarn|pip|python[.\d]*|py|bash|sh|cmd|pwsh|powershell|(?:pdf|xe|lua)?latex|latexmk|pandoc|(?:get|set|add|out|read|write|find|select|test|invoke|import|export|new|remove|copy|move|rename|start|stop|clear|convertto|convertfrom)-[a-z]+)\s+/i

// Keep source positions out of paths used by the filesystem, icons and
// clipboard. A range opens at its first line and retains its full label.
const position = /(?::([1-9]\d{0,6})(?::\d{1,7})?|#L([1-9]\d{0,6})(?:-L?\d{1,7})?)/
const trailingPosition = new RegExp(position.source + '$', 'i')
export type FileReference = { path: string; line?: number; suffix?: string }

export function fileReference(raw: string, link = false): FileReference | undefined {
  const text = raw.trim()
  const match = trailingPosition.exec(text)
  const path = localPath(match ? text.slice(0, match.index) : text, link)
  if (!path) return
  if (!match) return { path }
  if (isDirectoryPath(path)) return
  return { path, line: Number(match[1] || match[2]), suffix: match[0] }
}

export function localFile(raw: string, link = false) {
  return fileReference(raw, link)?.path
}

// Only accept an entire code span or link destination. Never turn one
// argument of a command into a button, nor interpret remote shares as local.
function localPath(path: string, link: boolean) {
  if (link) {
    if (/^file:\/\/\//i.test(path)) path = path.slice(7)
    try {
      // A literal percent is valid in a filename, alongside URL escapes such as %20.
      path = decodeURIComponent(path.replace(/%(?![\da-f]{2})/gi, '%25'))
    } catch {
      return
    }
    if (/^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1)
  }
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
    // ordinary text. A folder is checked again on disk only after a click.
    if (/^\/|^[\w-]+\.[a-z]{2,}[\\/]|[=;\x60]|[\\/]\s|\s[\\/]/i.test(path)) return
    if (/(?:^|[\\/])(?:con|nul|prn|aux|com[0-9]|lpt[0-9])(?:\.[^\\/]*)?[\\/]/i.test(path)) return
    return path
  }
  const name = path.split(/[\\/]/).at(-1)!
  if (!name || name === '.' || name === '..') return
  if (!absolute && !explicit.test(path)) {
    const root = path.split(/[\\/]/, 1)[0]
    if (!extension.test(name) || (!link && (root === path ? !bareFile(name) : /\s/.test(root)))) return
    if (root !== path && /^[\w-]+\.[a-z]{2,}$/i.test(root)) return
  }
  if (!link && !extension.test(name) && /\s/.test(name)) return
  return path
}

// Only consider renderer-owned local file paths. The native reader additionally
// verifies project containment, drive type, reparse points, size and magic bytes.
export function inlineImagePath(path: string) {
  return (
    imageExtension.test(path) &&
    !/^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path) &&
    localFile(path, true) === path
  )
}

export async function projectImage(cwd: string | undefined, path: string) {
  if (!cwd || !inlineImagePath(path)) return
  const src = await invoke<string>('inline_image', { cwd, path })
  if (/^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,/i.test(src)) return src
}

// In prose a suffix provides an unambiguous end, even following a space or
// before Chinese punctuation. Bound the scan per candidate on long messages.
const pathStart = /[a-z]:[\\/]|\.\.?[\\/]|\.?[\w-]+[\\/]|(?<!\p{Script=Han})\p{Script=Han}+[\\/]/u
// Only include spaces in an unqualified name if the author delimited it.
const quoted = /(?<=["'“‘《【])[^\\/"'”’》】\r\n]{1,250}\.[a-z][a-z0-9]{0,11}/
const unquoted =
  /(?<![\p{L}\p{M}\p{N}\p{Pd}])[\p{L}\p{N}_-][\p{L}\p{M}\p{N}\p{Pd}._]{0,250}\.[a-z][a-z0-9]{0,11}/u
const end = /$|\.(?![\w-])|[\s,:;!?'"，。！？：；、“”‘’（）)\]}【】《》]|\((?!\))/
const bareName = `(${quoted.source}${position.source}?(?=["'”’》】])|${unquoted.source}${position.source}?(?=${end.source}))`
const start = new RegExp(String.raw`(?<![\w./\\@#?=&+%-])(?:${pathStart.source}|${bareName})`, 'giu')
// In unquoted prose, stop at whitespace and sentence boundaries. A code
// span or explicit link can instead delimit a folder name containing spaces.
const folder = new RegExp(
  String.raw`^(?:[a-z]:[\\/])?(?:[\p{L}\p{M}\p{N}\p{Pd}_.+【】（）-]+[\\/])+(?=$|\.(?![\w-])|[\s,:;!?'"，。！？：；、“”‘’）)\]}】》])`,
  'iu',
)
const file = new RegExp(
  String.raw`^[^<>"|?*\r\n，。！？；、“”‘’]{1,2048}?\.[a-z0-9][a-z0-9_+-]{0,19}${position.source}?(?=${end.source}|\p{Script=Han})`,
  'iu',
)

export function proseFiles(text: string) {
  const matches: (FileReference & { index: number; end: number })[] = []
  if (
    /^(?:[a-z]:|\.\.?)[\\/][\w.\\/\p{Script=Han}-]*[\w\p{Script=Han}-]$/iu.test(text) &&
    localFile(text)
  )
    return [{ index: 0, end: text.length, path: text }]
  if (!/[.\\/]/.test(text)) return matches
  for (const candidate of text.matchAll(start)) {
    const index = candidate.index
    if (matches.length && index < matches.at(-1)!.end) continue
    // A bare host such as www.example.md is prose, even with a document suffix.
    if (/^www\..+\./i.test(candidate[0])) continue
    const before = text
      .slice(Math.max(0, index - 120), index)
      .split(/\r?\n/)
      .at(-1)!
      .trimStart()
    if (shell.test(before) || /(?:^|\s)\S*[:=]\/\/\S*$/.test(before)) continue
    const rest = text.slice(index, index + 2049)
    const raw = candidate[1] || folder.exec(rest)?.[0] || file.exec(rest)?.[0]
    if (!raw || (!candidate[1] && !drive.test(raw) && !explicit.test(raw) && /\s/.test(raw))) continue
    if (/^[ \t]+(?:--?\w|&&|[|<>])/.test(text.slice(index + raw.length, index + raw.length + 20)))
      continue
    const ref = fileReference(raw)
    if (ref) matches.push({ ...ref, index, end: index + raw.length })
  }
  return matches
}
