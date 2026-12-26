// A Markdown delimiter can turn existing text into a link or a heading.
// Only animate a visible append, never a rewrite of the preceding paragraph.
export function addedProse(previous: string, next: string) {
  const prefix = previous.trimEnd()
  return next.startsWith(prefix) && next.slice(prefix.length).trim() ? next.length - prefix.length : 0
}

type Mark = { range: StaticRange; start: number; layer: string }
const duration = 170
const layers = 10
let graphemes: Intl.Segmenter | undefined

// Ranges paint the glyphs in place. There are no wrapper spans to reconcile,
// unwrap or remove from a selection when a later chunk arrives.
function paint(mark: Mark, layer: string) {
  if (layer === mark.layer) return
  const registry = CSS.highlights
  const old = registry.get(mark.layer)
  if (old) {
    old.delete(mark.range)
    if (!old.size) registry.delete(mark.layer)
  }
  mark.layer = layer
  if (!layer) return
  const group = registry.get(layer)
  if (group) group.add(mark.range)
  else registry.set(layer, new Highlight(mark.range))
}

export function proseMotion(root: HTMLElement) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
  let previous: string | undefined
  let active: Mark[] = []
  let frame = 0

  function advance(now: number) {
    frame = 0
    active = active.filter((mark) => {
      const age = Math.max(0, now - mark.start)
      const keep = age < duration && !reduce.matches && mark.range.startContainer.isConnected
      paint(mark, keep ? 'ccg-prose-' + Math.floor((age * layers) / duration) : '')
      return keep
    })
    if (active.length) frame = requestAnimationFrame(advance)
  }

  function reveal(length: number) {
    const now = performance.now()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let leaf = walker.lastChild() as Text | null
    // Walk only the new tail. Leave enriched code, math and controls alone.
    while (leaf && length > 0 && active.length < 40) {
      const start = Math.max(0, leaf.length - length)
      const added = leaf.data.slice(start)
      if (leaf.parentElement?.closest('.snippet, .preview-host, .tex-block, .tex-inline, pre, button'))
        break
      if (added.trim()) {
        graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        const parts = Array.from(graphemes.segment(added))
        const size = Math.max(4, Math.ceil(parts.length / 4))
        for (let i = 0; i < parts.length; i += size) {
          const range = new StaticRange({
            startContainer: leaf,
            endContainer: leaf,
            startOffset: start + parts[i].index,
            endOffset: start + (parts[i + size]?.index ?? added.length),
          })
          const mark = { range, start: now + (i / size) * 12, layer: '' }
          paint(mark, 'ccg-prose-0')
          active.push(mark)
        }
      }
      length -= added.length
      leaf = walker.previousNode() as Text | null
    }
    if (active.length && !frame) frame = requestAnimationFrame(advance)
  }

  return {
    prepare(clean: DocumentFragment) {
      const next = clean.textContent || ''
      const added = addedProse(previous ?? root.textContent ?? '', next)
      previous = next
      if (!added || added > 512 || document.hidden || reduce.matches || !CSS.highlights) return
      return () => reveal(added)
    },
    finish() {
      previous = undefined
    },
    destroy() {
      cancelAnimationFrame(frame)
      for (const mark of active) paint(mark, '')
      active = []
    },
  }
}
