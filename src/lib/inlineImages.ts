import type { Attachment, Lang } from './claude'

// Draft-only references. The CLI receives a native image block at this
// position, never an invented file path or an extra line of prompt text.
export const imageRef = (n: number) => '[Image #' + n + ']'
export const imageLabel = (n: number, lang: Lang) => (lang === 'zh' ? '@图' : '@Image') + n

export function imageUrl(block: any): string | undefined {
  const s = block?.source
  if (
    s?.type === 'base64' &&
    /^image\/(png|jpe?g|webp|gif)$/i.test(s.media_type) &&
    typeof s.data === 'string' &&
    /^[A-Za-z0-9+/=\r\n]+$/.test(s.data)
  ) {
    return 'data:' + s.media_type + ';base64,' + s.data
  }
}

// Restore interleaving from both live and archived Claude content. Keep
// line breaks between consecutive text blocks, not around embedded images.
export function promptBlocks(content: any[], documents = false) {
  const images: string[] = []
  let text = ''
  let afterText = false
  for (const block of content) {
    if (block?.type === 'image') {
      const url = imageUrl(block)
      if (!url) continue
      text += imageRef(images.push(url))
      afterText = false
    } else if (
      (block?.type === 'text' && typeof block.text === 'string') ||
      (documents && block?.type === 'document')
    ) {
      if (afterText) text += '\n'
      text += block.type === 'document' ? '▤ ' + (block.title || 'Document') : block.text
      afterText = true
    }
  }
  return { text, images }
}

// References and thumbnails follow reading order. Re-index only on a
// structural edit, keeping file identities and ordinary typed text intact.
export function orderImages(text: string, files: Attachment[]) {
  if (!files.length) return { text, files }
  const ordered: Attachment[] = []
  const numbered = text.replace(/@"[^"\n\r]+"|\[Image #([1-9]\d*)\]/g, (token, number) => {
    const file = files[Number(number) - 1]
    if (!file?.data || ordered.includes(file)) return token
    return imageRef(ordered.push(file))
  })
  if (ordered.length === files.length && ordered.every((f, i) => f === files[i])) return { text, files }
  return { text: numbered, files: ordered }
}

export function inlineContent(text: string, files: Attachment[]) {
  const content: any[] = []
  let from = 0
  let count = 0
  function image(file: Attachment) {
    const [head, data] = file.data!.split(',')
    return {
      type: 'image',
      source: { type: 'base64', media_type: head.substring(5, head.indexOf(';')), data },
    }
  }
  if (files.length) {
    for (const match of text.matchAll(/@"[^"\n\r]+"|\[Image #([1-9]\d*)\]/g)) {
      if (Number(match[1]) !== count + 1 || !files[count]) continue
      const before = text.slice(from, match.index)
      if (before.trim()) content.push({ type: 'text', text: before })
      content.push(image(files[count++]))
      from = match.index + match[0].length
    }
    // Older drafts have no references and carry their images first.
    if (count < files.length) content.unshift(...files.slice(count).map(image))
  }
  const after = text.slice(from)
  if (after.trim()) content.push({ type: 'text', text: after })
  return content
}
