import { referenceTokens, type Quote } from './referenceTokens'
import { basename, type Attachment } from './claude'
import { imageLabel } from './inlineImages'
import { imageNames } from './imageNames'
import { fileReference } from './fold/fileLinks'

// The editor's mirror draws a glyph over these two non-breaking figure spaces.
// They have advance width in the textarea but never enter a CLI message.
export const iconSpace = '\u2007\u2007'

export type MentionPart = {
  label: string
  path?: string
  href?: string
  line?: number
  suffix?: string
  sessionId?: string
  quote?: Quote
  image?: number
  start: number
  end: number
  raw: string
}

export function isReference(part: MentionPart) {
  return !!(part.path || part.href || part.image || part.quote)
}

let graphemes: Intl.Segmenter | undefined
function excerpt(text: string, limit: number) {
  const line = text.replace(/\s+/g, ' ').trim()
  graphemes ??= new Intl.Segmenter()
  let count = 0
  for (const { index } of graphemes.segment(line)) {
    if (++count > limit) return line.slice(0, index) + '…'
  }
  return line
}

// The draft and transcript always use CLI notation. Only the textarea's
// display offsets refer to the short names. Same-named files stay distinct.
export type DraftEdit = { text: string; caret: number; literal?: number[] }

export function mentions(
  raw: string,
  history = false,
  imageCount = 0,
  names?: (string | undefined)[],
  literal?: number[],
) {
  const parts: MentionPart[] = []
  let value = '',
    cursor = 0
  function gap() {
    parts.push({ label: ' ', raw: '', start: value.length, end: value.length + 1 })
    value += ' '
  }
  function append(
    source: string,
    ref?: Omit<MentionPart, 'label' | 'raw' | 'start' | 'end'> & { title?: string },
  ) {
    if (!source) return
    const { path, href, line, suffix, image, sessionId, quote, title } = ref ?? {}
    let label = source
    if (quote) label = excerpt(quote.text, 20)
    else if (title) label = title
    else if (href) label = excerpt(href.replace(/^https?:\/\//i, ''), 40)
    else if (image) label = imageLabel(image, names?.[image - 1])
    else if (path) label = basename(path)
    // Adjacent parts always include a reference. Spacing belongs to the
    // display only, so removing a thumbnail restores the original sentence.
    if (
      value &&
      !/[\s（【《「『(]$/u.test(value) &&
      !/^[\s，。！？；：、）》】」』,.!?;:)]/u.test(label)
    )
      gap()
    const start = value.length
    if (!history && ref) value += iconSpace
    value += label
    parts.push({
      label,
      path,
      href,
      line,
      suffix,
      image,
      sessionId,
      quote,
      start,
      end: value.length,
      raw: source,
    })
  }
  for (const ref of referenceTokens(raw, literal)) {
    if (ref.image && ref.image > imageCount) continue
    if (ref.bare && (!history || !/[\\/]|^.+\.[a-z0-9_-]+$/i.test(ref.bare) || ref.bare.includes('://')))
      continue
    const file = ref.destination && !ref.href ? fileReference(ref.destination) : undefined
    if (ref.destination && !ref.href && !file) continue
    append(raw.slice(cursor, ref.index))
    append(ref.raw, file ? { ...ref, ...file } : ref)
    cursor = ref.index + ref.raw.length
  }
  append(raw.slice(cursor))
  // An image is a native block without a separator. Reserve the same space
  // for the caret that would appear before the next word.
  if (!history && parts.at(-1)?.image) gap()
  const files = parts.filter(isReference)
  function offset(position: number, right = false) {
    let extra = 0
    for (const p of parts) {
      if (!isReference(p) && p.raw) continue
      if (position <= p.start) break
      if (position < p.end) return p.start + extra + (right ? p.raw.length : 0)
      extra += p.raw.length - (p.end - p.start)
    }
    return position + extra
  }
  function replace(start: number, end: number, insert: string, plain = false): DraftEdit {
    const from = offset(start)
    const to = offset(end, true)
    const before = raw.slice(0, from) + insert
    const after = raw.slice(to)
    const keep = literal?.filter((at) => at < from) ?? []
    if (plain) {
      for (const ref of referenceTokens(insert)) {
        if (!ref.bare) keep.push(from + ref.index)
      }
    }
    if (literal) {
      for (const at of literal) if (at >= to) keep.push(at + before.length - to)
    }
    const prefix = mentions(before, false, imageCount, names, keep)
    // A prefix in the middle of a sentence has no trailing caret space.
    const caret = after ? (prefix.parts.findLast((p) => p.raw)?.end ?? 0) : prefix.value.length
    return { text: before + after, caret, literal: keep.length ? keep : undefined }
  }
  function edit(next: string, caret: number, forward = false): DraftEdit {
    if (next === value) return { text: raw, caret, literal }
    if (!literal?.length && !files.length && !next.includes('@"')) return { text: next, caret }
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
      return { text: raw, caret: forward ? end : start, literal }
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

// A plain Markdown link survives CLI history and editing without embedding
// another chat's messages or implicitly attaching its entire JSONL file.
export function sessionMention(title: string, path: string) {
  const name = title
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\[\]]/g, '\\$&')
  return '[Claude Code session: ' + name + '](<' + path.replaceAll('\\', '/') + '>)'
}

export function promptLabel(raw: string, files?: Attachment[]) {
  return raw.includes('@') ||
    raw.includes('://') ||
    raw.includes('](<') ||
    raw.includes('[Image #') ||
    raw.includes('[Claude Code session: ') ||
    raw.includes('[Quoted from ')
    ? mentions(raw, true, Infinity, files && imageNames(files)).value
    : raw
}
