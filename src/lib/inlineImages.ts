import { referenceTokens } from './referenceTokens'
import type { Attachment } from './claude'

// Draft-only references. The CLI receives a native image block at this
// position, never an invented file path or an extra line of prompt text.
export const imageRef = (n: number) => '[Image #' + n + ']'
export const imageLabel = (n: number, name?: string) => name || 'image-' + n

// A reference in the prompt points to the same bitmap as its thumbnail.
export function zoomImage(target: Element) {
  const ref = target.closest<HTMLElement>('[data-image-ref]')
  if (ref)
    return ref
      .closest('article')
      ?.querySelector<HTMLImageElement>(
        '.images [data-image="' + Number(ref.dataset.image) + '"] .thumb img',
      )
  return target.closest('[data-zoomable]')?.querySelector('img')
}

// Attachments and document previews hold the source on the bitmap. Markdown
// and Read previews already have it on the enclosing file action.
export function imageFilePath(image: HTMLImageElement) {
  return image.dataset.imagePath ?? image.closest<HTMLElement>('[data-file-path]')?.dataset.filePath
}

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
export function orderImages(text: string, files: Attachment[], literal?: number[]) {
  if (!files.length) return { text, files, literal }
  const ordered: Attachment[] = []
  let adjusted = literal
  let numbered = ''
  let from = 0
  for (const { image, index, raw } of referenceTokens(text, literal)) {
    if (!image) continue
    const file = files[image - 1]
    if (!file?.data || ordered.includes(file)) continue
    const token = imageRef(ordered.push(file))
    numbered += text.slice(from, index) + token
    from = index + raw.length
    // A renumbering such as #10 -> #9 also shifts later literal examples.
    if (adjusted && token.length !== raw.length) {
      const delta = token.length - raw.length
      adjusted = adjusted.map((at) => (at >= numbered.length - delta ? at + delta : at))
    }
  }
  numbered += text.slice(from)
  if (ordered.length === files.length && ordered.every((f, i) => f === files[i]))
    return { text, files, literal }
  return { text: numbered, files: ordered, literal: adjusted }
}

export function inlineContent(text: string, files: Attachment[], literal?: number[]) {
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
    for (const ref of referenceTokens(text, literal)) {
      if (ref.image !== count + 1 || !files[count]) continue
      const before = text.slice(from, ref.index)
      if (before.trim()) content.push({ type: 'text', text: before })
      content.push(image(files[count++]))
      from = ref.index + ref.raw.length
    }
    // Older drafts have no references and carry their images first.
    if (count < files.length) content.unshift(...files.slice(count).map(image))
  }
  const after = text.slice(from)
  if (after.trim()) content.push({ type: 'text', text: after })
  return content
}
