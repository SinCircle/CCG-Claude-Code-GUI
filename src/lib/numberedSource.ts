import { highlightCode } from './syntax'

// A full editor-sized document uses one marker per logical line. Collapse
// large files into fixed-height runs to keep the DOM bounded even for a 2 MiB
// file made entirely of newlines. A run has no soft breaks.
export const wrapLimit = 12000
const lineStride = (count: number) => (count > wrapLimit ? 256 : 1)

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
  const stride = lineStride(count)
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

type Options = {
  text: string
  language: string
  count: number
  target?: { line: number }
  wrap: boolean
  select: (line: number) => void
}

export function numberedSource(node: HTMLPreElement, options: Options) {
  let revision = 0
  const markers = node.getElementsByClassName('line-number')
  let current: Element | undefined

  // A wrapped logical line runs to the next marker. For large, unwrapped
  // documents each marker represents a run of equal-height lines.
  let pendingCenter = false
  function locate(center = false) {
    current?.classList.remove('current')
    current?.removeAttribute('data-located')
    current = undefined
    const line = options.target?.line
    if (!line || line > options.count) {
      pendingCenter = false
      delete node.dataset.targetLine
      return
    }
    const stride = lineStride(options.count)
    const index = Math.floor((line - 1) / stride)
    const marker = markers[index]
    const body = node.parentElement
    if (!marker || !body || !node.clientHeight) {
      // A slow read can finish while another file is selected.
      pendingCenter ||= center
      return
    }
    const rect = marker.getBoundingClientRect()
    const box = node.getBoundingClientRect()
    const offset = ((line - 1) % stride) * rect.height
    const y = rect.top + offset
    const height = options.wrap
      ? (markers[index + 1]?.getBoundingClientRect().top ?? box.bottom) - y
      : rect.height
    current = marker
    if (stride === 1) marker.classList.add('current')
    else {
      // Overlay only the requested number within the sticky run of up to 256.
      marker.setAttribute('data-located', String(line))
      node.style.setProperty('--line-offset', offset + 'px')
    }
    node.dataset.targetLine = String(line)
    node.style.setProperty('--line-y', y - box.top + 'px')
    node.style.setProperty('--line-height', height + 'px')
    if (center || pendingCenter)
      body.scrollTop +=
        y - body.getBoundingClientRect().top - Math.max(0, (body.clientHeight - height) / 2)
    pendingCenter = false
  }
  function click(event: MouseEvent) {
    const el = event.target
    if (!(el instanceof HTMLElement) || !el.classList.contains('line-number')) return
    const rect = el.getBoundingClientRect()
    const offset = Math.floor((event.clientY - rect.top) / rect.height)
    options.select(parseInt(el.dataset.line!, 10) + offset)
  }
  function render({ text, language, count }: Options) {
    const version = ++revision
    node.style.setProperty('--digits', String(Math.max(2, String(count).length)))
    const plain = document.createDocumentFragment()
    plain.append(text)
    node.replaceChildren(numberLines(plain, count))
    if (!language || count > wrapLimit) return
    void highlightCode(text, language).then((highlighted) => {
      if (!highlighted || version !== revision || !node.isConnected) return
      const selection = document.getSelection()
      if (selection && !selection.isCollapsed && selection.containsNode(node, true)) return
      node.replaceChildren(numberLines(highlighted, count))
      locate()
    })
  }
  function update(next: Options) {
    const changed = next.text !== options.text || next.language !== options.language
    const jump = next.target !== options.target || next.wrap !== options.wrap
    options = next
    if (changed) render(next)
    if (changed || jump) locate(true)
  }
  render(options)
  locate(true)
  const observer = new ResizeObserver(() => locate())
  observer.observe(node)
  node.addEventListener('click', click)
  return {
    update,
    destroy: () => {
      revision++
      observer.disconnect()
      node.removeEventListener('click', click)
    },
  }
}
