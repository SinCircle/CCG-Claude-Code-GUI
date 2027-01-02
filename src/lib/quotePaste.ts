import { fileReference, localFile } from './fold/fileLinks'
import { fileMention } from './mentions'
import { quoteMention, referenceTokens, webAddress } from './referenceTokens'

function pastedLink(line: string) {
  const target = line.match(/^\[([^\[\]\n]+)\]\((?:<([^<>]+)>|([^<>]+))\)$/)
  if (target) {
    const destination = target[2] || target[3]
    if (webAddress(destination) || fileReference(destination))
      return '[' + target[1] + '](<' + destination + '>)'
    return
  }
  const address = webAddress(/^www\.[^\s/]+\./i.test(line) ? 'https://' + line : line)
  if (address) return '<' + address + '>'
  // Explorer's "Copy as path" includes quotes. A raw filesystem path can
  // contain a literal %20, so decode only explicit file URLs and Markdown.
  const path = line.replace(/^"([^"]+)"$/, '$1')
  if (/^file:\/\/\//i.test(path)) {
    const ref = fileReference(path)
    if (ref && !ref.line) return fileMention(ref.path)
  } else if (/^(?:[a-z]:|\.{1,2})[\\/]/i.test(path) || /^[^\s/\\]+[\\/]\S+$/.test(path)) {
    const file = localFile(path)
    if (file) return fileMention(file)
  }
}

function pastedLinks(text: string) {
  const links: string[] = []
  for (const line of text.split('\n')) {
    const link = pastedLink(line.trim())
    if (!link) return
    links.push(link)
  }
  return links.join('\n')
}

export function pasteReference(text: string) {
  const normalized = text.replace(/\r\n?/g, '\n')
  const trimmed = normalized.trim()
  if (!trimmed) return
  if (trimmed.startsWith('[Quoted from ')) {
    const first = referenceTokens(trimmed).next().value
    if (first?.quote && first.raw === trimmed) return trimmed
  }
  // A long, signed download URL is still one link. Leave prose and code
  // alone, including pasted blocks that happen to contain a URL.
  const links = pastedLinks(trimmed)
  if (links) return links
  let length = 0
  let lines = 1
  for (const char of normalized) {
    if (char === '\n') lines++
    if (++length >= 500 || lines >= 10) return quoteMention({ source: 'Clipboard', text: normalized })
  }
}

// Intercept only an actual paste into a writable composer. Leave images,
// short prompts and paste-as-plain-text to the existing native handlers.
export function quotePaste(area: HTMLTextAreaElement, insert: (text: string) => void) {
  const events = new AbortController()
  const { signal } = events
  let plain = false
  function reset() {
    plain = false
  }
  area.addEventListener(
    'keydown',
    (e) => {
      plain = (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v'
    },
    { signal },
  )
  area.addEventListener('keyup', reset, { signal })
  area.addEventListener('blur', reset, { signal })
  area.addEventListener(
    'paste',
    (e) => {
      const data = e.clipboardData
      if (plain || e.defaultPrevented || area.readOnly || !data || data.files.length) return
      const text = data.getData('text/plain') || data.getData('text/uri-list').replace(/^#.*$/gm, '')
      const ref = pasteReference(text)
      if (!ref) return
      e.preventDefault()
      insert(ref)
    },
    { signal },
  )
  return { destroy: () => events.abort() }
}
