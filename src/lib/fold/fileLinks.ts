const drive = /^[a-z]:[\\/]/i
const explicit = /^(?:\.{1,2}[\\/]|\/(?!\/))/
const extension = /\.[a-z0-9][a-z0-9_+-]{0,19}$/i
const imageExtension = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i
const shell =
  /^(?:(?:[$>]|PS>)\s+|(?:cd|ls|cat|type|echo|dir|git|rg|cp|mv|rm|start|open|node|npm|pnpm|yarn|pip|python[.\d]*|py|bash|sh|cmd|pwsh|powershell|[a-z]+-[a-z]+)\s+)/i

// Only accept an entire code span or link destination. Never turn one
// argument of a command into a button, nor interpret remote shares as local.
export function localFile(raw: string, link = false) {
  let path = raw.trim()
  if (link) {
    if (/^file:\/\/\//i.test(path)) path = path.slice(7)
    try {
      path = decodeURIComponent(path.replace(/#L\d+(?:-L?\d+)?$/i, ''))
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
    /[\x00-\x1f<>:"|?*]|[\\/]{2}|[\\/]$/.test(tail) ||
    /&&|\$\(|;\s|\s(?:--?[\w-]+|[&;])(?:\s|$)|\s+(?:[a-z]:|\.\.?)[\\/]/i.test(path) ||
    /\.(?:exe|bat|cmd|ps1|sh|py|js)\s+\S/i.test(path) ||
    /^(?:\\|@|~|\$)|^[^\\/]*@[^\s]+/.test(path) ||
    shell.test(path)
  )
    return
  const name = path.split(/[\\/]/).at(-1)!
  if (!name || name === '.' || name === '..') return
  if (!absolute && !explicit.test(path)) {
    const root = path.split(/[\\/]/, 1)[0]
    if (!extension.test(name) || (!link && (root === path || /\s/.test(root)))) return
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

// In prose a suffix provides an unambiguous end, even following a space or
// before Chinese punctuation. Bound the scan per candidate on long messages.
const start =
  /(?<![\w./\\@#?=&+-])(?:[a-z]:[\\/]|\.\.?[\\/]|\.?[\w-]+[\\/]|(?<!\p{Script=Han})\p{Script=Han}+[\\/]|(?<!\p{Script=Han})([\w\p{Script=Han}-][\w.\p{Script=Han}-]{0,250}\.(?:png|jpe?g|gif|webp|avif|bmp))(?=$|\.(?![\w-])|[\s,:;!?'"，。！？；、“”‘’）)\]}】》]))/giu
const file =
  /^[^<>"|?*\r\n，。！？；、“”‘’]{1,2048}?\.[a-z0-9][a-z0-9_+-]{0,19}(?=$|\.(?![\w-])|[\s,:;!?'"，。！？；、“”‘’）)\]}】》]|[\p{Script=Han}])/iu

export function proseFiles(text: string) {
  const matches: { index: number; path: string }[] = []
  if (
    /^(?:[a-z]:|\.\.?)[\\/][\w.\\/\p{Script=Han}-]*[\w\p{Script=Han}-]$/iu.test(text) &&
    localFile(text)
  )
    return [{ index: 0, path: text }]
  if (!text.includes('.')) return matches
  for (const candidate of text.matchAll(start)) {
    const index = candidate.index
    if (matches.length && index < matches.at(-1)!.index + matches.at(-1)!.path.length) continue
    const before = text
      .slice(Math.max(0, index - 120), index)
      .split(/\r?\n/)
      .at(-1)!
      .trimStart()
    if (shell.test(before) || /(?:^|\s)\S*[:=]\/\/\S*$/.test(before)) continue
    const raw = candidate[1] || file.exec(text.slice(index, index + 2049))?.[0]
    if (!raw || (!drive.test(raw) && !explicit.test(raw) && /\s/.test(raw))) continue
    if (/^[ \t]+(?:--?\w|&&|[|<>])/.test(text.slice(index + raw.length, index + raw.length + 20)))
      continue
    const path = localFile(raw, !!candidate[1])
    if (path) matches.push({ index, path })
  }
  return matches
}
