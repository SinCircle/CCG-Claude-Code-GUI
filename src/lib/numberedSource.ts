import { highlightCode } from './syntax'

// A full editor-sized document uses one marker per logical line. Collapse
// large files into fixed-height runs to keep the DOM bounded even for a 2 MiB
// file made entirely of newlines. A run has no soft breaks.
export const wrapLimit = 12000

export function lineCount(source: string) {
  let count = 1
  const breaks = /\r\n?|\n/g
  while (breaks.test(source)) count++
  return count
}

function marker(line: number, stride: number, count: number) {
  const span = document.createElement('span')
  span.className = 'line-number'
  span.setAttribute('aria-hidden', 'true')
  let label = String(line)
  for (let i = line + 1; i < line + stride && i <= count; i++) label += '\n' + i
  span.dataset.line = label
  return span
}

// Keep the original line breaks as text. Inline, empty marker elements have
// no clipboard content and follow soft wrapping without measuring any rows.
function numberLines(fragment: DocumentFragment, count: number) {
  const stride = count > wrapLimit ? 256 : 1
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  let line = 1
  fragment.prepend(marker(line, stride, count))
  for (const node of nodes) {
    const text = node.data
    const breaks = /\r\n?|\n/g
    let start = 0
    let split: DocumentFragment | undefined
    while (breaks.test(text)) {
      line++
      if ((line - 1) % stride) continue
      split ??= document.createDocumentFragment()
      split.append(text.slice(start, breaks.lastIndex), marker(line, stride, count))
      start = breaks.lastIndex
    }
    if (split) {
      if (start < text.length) split.append(text.slice(start))
      node.replaceWith(split)
    }
  }
  return fragment
}

type Options = { text: string; language: string; count: number }

export function numberedSource(node: HTMLPreElement, options: Options) {
  let revision = 0
  function update({ text, language, count }: Options) {
    const version = ++revision
    node.style.setProperty('--digits', String(Math.max(2, String(count).length)))
    const plain = document.createDocumentFragment()
    plain.append(text)
    node.replaceChildren(numberLines(plain, count))
    if (count > wrapLimit) return
    void highlightCode(text, language).then((highlighted) => {
      if (!highlighted || version !== revision || !node.isConnected) return
      const selection = document.getSelection()
      if (selection && !selection.isCollapsed && selection.containsNode(node, true)) return
      node.replaceChildren(numberLines(highlighted, count))
    })
  }
  update(options)
  return {
    update,
    destroy: () => {
      revision++
    },
  }
}
