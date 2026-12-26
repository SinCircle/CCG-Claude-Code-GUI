import { quoteMention, referenceTokens } from './referenceTokens'

export function pasteReference(text: string) {
  const normalized = text.replace(/\r\n?/g, '\n')
  const trimmed = normalized.trim()
  if (!trimmed) return
  if (trimmed.startsWith('[Quoted from ')) {
    const first = referenceTokens(trimmed).next().value
    if (first?.quote && first.raw === trimmed) return trimmed
  }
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
      const ref = pasteReference(data.getData('text/plain'))
      if (!ref) return
      e.preventDefault()
      insert(ref)
    },
    { signal },
  )
  return { destroy: () => events.abort() }
}
