import { highlightCode } from '../syntax'
import type { Fragment } from './characterDiff'

type Token = { start: number; end: number; name: string }

// Tokenize the two revisions independently so multiline strings and comments
// keep their colour even when the opening delimiter is inside a folded gap.
export async function reviewTokens(source: string, language: string) {
  const root = await highlightCode(source, language)
  if (!root) return
  const lines = new Map<number, Token[]>()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let number = 1,
    column = 0
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const name = node.parentElement?.className
    const pieces = node.data.split('\n')
    for (const [i, piece] of pieces.entries()) {
      if (i) {
        number++
        column = 0
      }
      if (name && piece) {
        const spans = lines.get(number) ?? []
        spans.push({ start: column, end: column + piece.length, name })
        lines.set(number, spans)
      }
      column += piece.length
    }
  }
  return lines
}

export type ReviewFragment = Fragment & { syntax?: string }

// Changed characters take precedence over syntax colour. Always render the
// original text, never the highlighter's HTML.
export function reviewFragments(text: string, marks?: Fragment[], tokens?: Token[]) {
  if (!tokens) return marks
  const result: ReviewFragment[] = []
  let offset = 0,
    i = 0
  for (const part of marks ?? [{ text, changed: false }]) {
    const end = offset + part.text.length
    if (part.changed) {
      result.push(part)
      offset = end
    }
    while (offset < end) {
      while (i < tokens.length && tokens[i].end <= offset) i++
      const token = tokens[i]
      const inside = token && token.start <= offset
      const next = Math.min(end, inside ? token.end : (token?.start ?? end))
      result.push({
        text: text.slice(offset, next),
        changed: false,
        syntax: inside ? token.name : undefined,
      })
      offset = next
    }
  }
  return result
}
