// Locate the selected, rendered words rather than the event index. The
// timeline can omit older turns and move intermediate replies into a fold.
const hidden =
  '[hidden], [inert], [aria-hidden="true"], .actions, .copy, .snippet-title, .media-card, .katex-mathml, svg'
const blocks = 'pre, tr, li, p, h1, h2, h3, h4, h5, h6'
const units: Record<string, string> = {
  p: 'paragraph',
  li: 'list item',
  tr: 'table row',
  pre: 'code block',
}

function visible(node: Node) {
  const el = node.parentElement
  return (
    el &&
    !el.closest(hidden) &&
    (!el.isConnected || el.checkVisibility?.({ visibilityProperty: true }) !== false)
  )
}

function edge(range: Range, end = false) {
  const root = range.commonAncestorContainer
  if (root instanceof Text) return visible(root) ? root : null
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) => {
    if (!range.intersectsNode(node) || !visible(node)) return NodeFilter.FILTER_SKIP
    const from = node === range.startContainer ? range.startOffset : 0
    const to = node === range.endContainer ? range.endOffset : undefined
    return (node as Text).data.slice(from, to).trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
  })
  return (end ? walker.lastChild() : walker.firstChild()) as Text | null
}

function excerpt(value: string, length = 30, tail = false) {
  const words = Array.from(value.replace(/\s+/g, ' ').trim())
  if (!words.length) return ''
  const short = words.length <= length
  const part = tail ? words.slice(-length) : words.slice(0, length)
  return '“' + (!short && tail ? '…' : '') + part.join('') + (!short && !tail ? '…' : '') + '”'
}

function label(element?: Element | null) {
  if (!element) return ''
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let text = ''
  for (let n = walker.nextNode(); n && text.length < 64; n = walker.nextNode())
    if (visible(n)) text += (n as Text).data.slice(0, 64)
  return excerpt(text)
}

// Cross inline markup (e.g. two identical bold phrases), but stay within the
// same paragraph, list item or code block. Never sample an adjacent message.
function context(node: Text, offset: number, before = false) {
  const block = node.parentElement!.closest(blocks)
  const slice = (s: string) => (before ? s.slice(-64) : s.slice(0, 64))
  let text = before
    ? node.data.slice(Math.max(0, offset - 64), offset)
    : node.data.slice(offset, offset + 64)
  if (block && text.length < 24) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    walker.currentNode = node
    while (text.length < 24) {
      const next = before ? walker.previousNode() : walker.nextNode()
      if (!next || next.parentElement?.closest(blocks) !== block) break
      if (!visible(next)) continue
      const part = slice((next as Text).data)
      text = before ? part + text : text + part
    }
  }
  return excerpt(text, 18, before)
}

function locate(text: Text) {
  const el = text.parentElement!
  const agent = el.closest('.agents')
  const side = el.closest('.side-chat .log')
  const timeline = el.closest('.timeline')
  if (!agent && !side && !timeline) return
  const name = label(agent?.querySelector(':scope > .bar h3'))
  const channel =
    agent || timeline?.classList.contains('embedded')
      ? 'Subagent' + (name ? ' ' + name : '')
      : side
        ? 'Side chat'
        : 'Main chat'
  const row = el.closest(
    'article, .tool, .answer, .log > .question, .additional > .prompt, .notice, .summary',
  )
  const tool = el.closest<HTMLElement>('.tool')
  let role = ''
  if (tool) {
    const data = el.closest('.data')
    const progress = data?.querySelector('header span')?.textContent?.match(/^(Progress|进度)$/)
    const kind = data ? (progress ? 'progress' : 'output') : el.closest('.body') ? 'input' : 'call'
    role = (tool.dataset.toolName?.replace(/\s+/g, ' ').trim().slice(0, 48) || 'Tool') + ' ' + kind
  } else if (row?.matches('.user, .question')) role = 'user message'
  else if (row?.matches('.additional > .prompt')) role = 'assignment'
  else if (row?.matches('article, .answer')) role = 'assistant reply'
  else if (row?.matches('.notice')) role = 'notice'
  else if (row?.matches('.summary')) role = 'activity'

  let request = ''
  if (role === 'assistant reply' || tool) {
    let previous = el.closest('.timeline > *, .log > *')?.previousElementSibling
    while (previous && !previous.matches('article.user, .question'))
      previous = previous.previousElementSibling
    request = label(previous?.matches('.question') ? previous : previous?.querySelector('.prompt'))
  }
  const source = [channel, role, request && 'after user request ' + request].filter(Boolean).join(' · ')
  const prose = el.closest('.prose')
  const block = el.closest(blocks)
  let unit = ''
  let index = 0
  if (prose && block && prose.contains(block)) {
    const tag = block.localName
    unit = units[tag] || 'heading'
    index = Array.from(prose.querySelectorAll(units[tag] ? tag : 'h1,h2,h3,h4,h5,h6')).indexOf(block) + 1
  }
  return { row, source, unit, index, block }
}

export function quoteSource(range: Range): string {
  if (range.collapsed) return ''
  const first = edge(range)
  const last = edge(range, true)
  if (!first || !last) return ''
  const from = locate(first)
  const to = last === first ? from : locate(last)
  if (!from || !to) return ''
  const parts = [from.source]
  const start = from.unit && from.unit + ' ' + from.index
  const finish = to.unit && to.unit + ' ' + to.index
  if (from.row !== to.row || from.source !== to.source) {
    parts.push(start, 'through ' + to.source, finish)
  } else if (from.block !== to.block && from.unit && from.unit === to.unit) {
    parts.push(from.unit + 's ' + from.index + '–' + to.index)
  } else parts.push(start, from.block !== to.block && finish ? 'through ' + finish : '')
  const left = context(first, first === range.startContainer ? range.startOffset : 0, true)
  const right = context(last, last === range.endContainer ? range.endOffset : last.length)
  if (left) parts.push('preceded by ' + left)
  if (right) parts.push('followed by ' + right)
  return parts.filter(Boolean).join(' · ')
}
