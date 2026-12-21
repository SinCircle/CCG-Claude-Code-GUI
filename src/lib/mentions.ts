import { basename, type Lang } from './claude'
import { imageLabel } from './inlineImages'

export type MentionPart = {
  label: string
  path?: string
  image?: number
  start: number
  end: number
  raw: string
}

// The draft and transcript always use CLI notation. Only the textarea's
// display offsets refer to the short names. Same-named files stay distinct.
export function mentions(raw: string, history = false, imageCount = 0, lang: Lang = 'en') {
  const parts: MentionPart[] = []
  let value = '',
    cursor = 0
  function append(source: string, path?: string, image?: number) {
    if (!source) return
    const label = image ? imageLabel(image, lang) : path ? '@' + basename(path) : source
    // Adjacent parts always include a reference. Spacing belongs to the
    // display only, so removing a thumbnail restores the original sentence.
    if (
      value &&
      !/[\s（【《「『(]$/u.test(value) &&
      !/^[\s，。！？；：、）》】」』,.!?;:)]/u.test(label)
    ) {
      parts.push({ label: ' ', raw: '', start: value.length, end: value.length + 1 })
      value += ' '
    }
    const start = value.length
    value += label
    parts.push({ label, path, image, start, end: value.length, raw: source })
  }
  if (raw.includes('@') || imageCount) {
    for (const match of raw.matchAll(
      /@"([^"\n\r]+)"|(?<![a-zA-Z0-9_.+%-])@([^\s"'<>，。！？；、\[]+)|\[Image #([1-9]\d*)\]/gu,
    )) {
      const path = match[1] || match[2]
      const image = match[3] ? Number(match[3]) : undefined
      if (image && image > imageCount) continue
      if (
        !image &&
        !match[1] &&
        (!history || !/[\\/]|^.+\.[a-z0-9_-]+$/i.test(path) || path.includes('://'))
      )
        continue
      append(raw.slice(cursor, match.index))
      append(match[0], path, image)
      cursor = match.index + match[0].length
    }
  }
  append(raw.slice(cursor))
  const files = parts.filter((p) => p.path || p.image)
  function offset(position: number, right = false) {
    let extra = 0
    for (const p of parts) {
      if (!p.path && !p.image && p.raw) continue
      if (position <= p.start) break
      if (position < p.end) return p.start + extra + (right ? p.raw.length : 0)
      extra += p.raw.length - p.label.length
    }
    return position + extra
  }
  function replace(start: number, end: number, insert: string) {
    const from = offset(start)
    const next = raw.slice(0, from) + insert + raw.slice(offset(end, true))
    return {
      text: next,
      caret: mentions(next.slice(0, from + insert.length), false, imageCount, lang).value.length,
    }
  }
  function edit(next: string, caret: number, forward = false) {
    if (next === value) return { text: raw, caret }
    if (!files.length && !next.includes('@"')) return { text: next, caret }
    // Compare from the caret so repeated words and identical basenames do
    // not move a reference to the wrong side of an insertion.
    let suffix = 0
    while (
      suffix < next.length - caret &&
      suffix < value.length &&
      value[value.length - 1 - suffix] === next[next.length - 1 - suffix]
    )
      suffix++
    let start = 0
    while (start < caret && start < value.length - suffix && value[start] === next[start]) start++
    const end = value.length - suffix
    const insert = next.slice(start, next.length - suffix)
    // Backspace and Delete cross a display-only gap in the same direction
    // as the key, without deleting an adjacent reference or user text.
    if (!insert && end === start + 1 && parts.some((p) => !p.raw && p.start === start)) {
      return { text: raw, caret: forward ? end : start }
    }
    return replace(start, end, insert)
  }
  return { parts, files, value, offset, replace, edit }
}

export function mentionQuery(prefix: string) {
  return (
    prefix.match(/^\/[^\s]*$/)?.[0] ||
    prefix.match(/(?<![a-zA-Z0-9_.+%-])(@[^\s@"，。！？；、]*)$/u)?.[1] ||
    ''
  )
}

export function fileMention(path: string) {
  return '@"' + path + '"'
}

export function promptLabel(raw: string, lang: Lang = 'en') {
  return raw.includes('@') || raw.includes('[Image #') ? mentions(raw, true, Infinity, lang).value : raw
}
