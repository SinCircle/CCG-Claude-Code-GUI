import { diffArrays } from 'diff'

type Line = { text: string; kind: string; edit?: number }
export type Fragment = { text: string; changed: boolean }

let segmenter: Intl.Segmenter | undefined
function characters(text: string) {
  if (/^[\x00-\x7f]*$/.test(text)) return text.split('')
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return Array.from(segmenter.segment(text), (s) => s.segment)
}

// Match only adjacent deletion/addition runs within the same edit. Leave the
// original text, context, line numbers, quoting and undo data untouched.
export function characterDiff<T extends Line>(
  lines: readonly (T | null)[],
  start = 0,
  end = lines.length,
) {
  const marks = new Map<T, Fragment[]>()
  // Bound the total work per render, including partial streaming updates.
  let budget = 24_000
  const until = performance.now() + 10
  function compare(left: T[], right: T[]) {
    const old = left.map((line) => line.text).join('\n')
    const next = right.map((line) => line.text).join('\n')
    if (!old || !next || old === next || old.length + next.length > budget) return
    budget -= old.length + next.length
    const diff = diffArrays(characters(old), characters(next), { maxEditLength: 256, timeout: 6 })
    if (!diff) return

    // An insertion can split a line. Project the unchanged spans back to
    // each side independently instead of pairing shifted lines by index.
    for (const [rows, skip] of [
      [left, 'added'],
      [right, 'removed'],
    ] as const) {
      let row = 0
      let pieces: Fragment[] = []
      const flush = () => {
        const line = rows[row++]
        if (
          line &&
          pieces.some((p) => p.changed) &&
          (pieces.length > 1 || (left.length === 1 && right.length === 1))
        )
          marks.set(line, pieces)
        pieces = []
      }
      for (const part of diff) {
        if (part[skip]) continue
        const texts = part.value.join('').split('\n')
        for (let i = 0; i < texts.length; i++) {
          if (i) flush()
          if (texts[i]) pieces.push({ text: texts[i], changed: part.added || part.removed })
        }
      }
      flush()
    }
  }

  for (let i = 0; i < end && budget > 0;) {
    const first = lines[i]
    if (!first || (first.kind !== '-' && first.kind !== 'del')) {
      i++
      continue
    }
    const a = i
    while (lines[i]?.edit === first.edit && (lines[i]?.kind === '-' || lines[i]?.kind === 'del')) i++
    const b = i
    while (lines[i]?.edit === first.edit && (lines[i]?.kind === '+' || lines[i]?.kind === 'add')) i++
    if (b === i || i <= start) continue
    if (i - b === b - a) {
      for (let j = 0; j < b - a; j++) {
        if (b + j < start || a + j >= end) continue
        if (performance.now() > until) return marks
        compare([lines[a + j]!], [lines[b + j]!])
      }
    } else if (i - a <= 160 && performance.now() < until) {
      compare(lines.slice(a, b) as T[], lines.slice(b, i) as T[])
    }
  }
  return marks
}
