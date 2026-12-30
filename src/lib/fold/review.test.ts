import { describe, expect, it } from 'vitest'
import { reviewBlocks, reviewContext, reviewDiff, reviewPageSize, type ReviewFile } from './review'
import { reviewFragments } from './reviewSyntax'
import { characterDiff } from './characterDiff'

function review(before: string | null, after: string) {
  const file: ReviewFile = {
    path: 'src/main.ts',
    calls: ['edit'],
    before,
    after,
    created: before === null,
    status: 'ready',
  }
  return reviewDiff(file)!
}

describe('turn review context', () => {
  it('reveals leading, middle and trailing context from the closest edits', () => {
    const original = Array.from({ length: 120 }, (_, i) => 'line ' + (i + 1))
    const next = original.slice()
    next.splice(79, 1, 'replacement')
    next.splice(9, 1, 'new', 'extra')
    const diff = review(original.join('\r\n'), next.join('\r\n'))
    expect([diff.added, diff.removed]).toEqual([3, 2])
    const gaps = diff.lines.filter((row) => row.kind === 'gap')
    expect(gaps.map((g) => [g.edge, g.number, g.count])).toEqual([
      ['start', 1, 6],
      ['middle', 15, 63],
      ['end', 85, 37],
    ])
    const visible = gaps.map((g) => reviewContext(g, 4))
    expect(
      visible.map(({ above, below, remaining }) => [
        above.map((l) => l.number),
        below.map((l) => l.number),
        remaining,
      ]),
    ).toEqual([
      [[], [3, 4, 5, 6], 2],
      [[15, 16], [76, 77], 59],
      [[85, 86, 87, 88], [], 33],
    ])
    const all = diff.lines.flatMap((row) => {
      if (row.kind !== 'gap') return [row]
      const context = reviewContext(row, 200)
      return [...context.above, ...context.below]
    })
    const current = all.filter((row) => row.kind !== '-')
    expect(current.map((row) => row.text)).toEqual(next)
    expect(current.map((row) => row.number)).toEqual(next.map((_, i) => i + 1))
    expect(all.filter((row) => row.kind === '-').map((row) => row.number)).toEqual([10, 80])
    expect(all.filter((row) => row.kind !== '+').map((row) => row.text)).toEqual(original)
  })
  it('avoids an empty fold and preserves blank lines and edits at both file edges', () => {
    expect(review('same\n', 'same\n').lines).toEqual([])
    const before = 'old\n1\n2\n\n4\n5\n6\n7\nold\n'
    const diff = review(before, before.replaceAll('old', 'new'))
    expect(diff.lines.some((row) => row.kind === 'gap')).toBe(false)
    expect(diff.lines.filter((row) => row.text === '').map((row) => row.number)).toEqual([4])
    expect(diff.lines.filter((row) => row.kind === '+').map((row) => row.number)).toEqual([1, 9])
  })
  it('counts every changed line while bounding initial renders of long files', () => {
    const diff = review(null, 'created\n'.repeat(1400))
    expect(diff.limited).toBe(true)
    expect(reviewBlocks(diff.lines, reviewPageSize)[0].rows).toHaveLength(1200)
    expect(reviewBlocks(diff.lines, 2 * reviewPageSize)[0].rows).toHaveLength(1400)
    expect(diff.added).toBe(1400)
    expect(diff.removed).toBe(0)
    const single = review('old\n', '')
    expect(single.lines).toEqual([{ number: 1, kind: '-', text: 'old' }])
  })
  it('keeps nearby edits together and separates distant edits without repeating context', () => {
    const old = Array.from({ length: 50 }, (_, i) => 'text ' + (i + 1))
    const next = old.slice()
    next.splice(49, 1)
    next.splice(37, 1, 'Z')
    next.splice(7, 1, 'Y')
    next.splice(4, 1, 'part A', 'part B')
    const diff = review(old.join('\n') + '\n', next.join('\n') + '\n')
    const groups = reviewBlocks(diff.lines, reviewPageSize)
    expect(groups.filter((block) => block.rows.length)).toHaveLength(3)
    expect(groups.flatMap(({ rows, gap }) => (gap ? [...rows, gap] : rows))).toEqual(diff.lines)
    expect(diff.changes.map((c) => c.target)).toEqual([5, 9, 39, 50])
    expect(diff.changes.map((c) => diff.lines[c.row].number)).toEqual([5, 8, 38, 50])
    expect(diff.changes.map((c) => diff.lines[c.row].text)).toEqual([
      'text 5',
      'text 8',
      'text 38',
      'text 50',
    ])
  })
  it('retains every anchor across pages of small, disjoint edits in one file', () => {
    const original = Array.from({ length: 1440 }, (_, i) => 'item ' + i + '\n')
    const updated = original.map((text, i) => (i % 9 === 4 ? 'insert ' + i + '\n' + text : text))
    const diff = review(original.join('') + 'remove\n', updated.join('') + 'last\n')
    expect(diff.changes).toHaveLength(161)
    for (let i = 0; i < 160; i++) {
      expect(diff.changes[i].target).toBe(5 + i * 10)
      expect(diff.lines[diff.changes[i].row].text).toBe('insert ' + (4 + i * 9))
    }
    const last = diff.changes[160]
    expect(last.row).toBeGreaterThan(reviewPageSize)
    expect(last.target).toBe(1601)
    expect(diff.lines[last.row]).toMatchObject({ text: 'remove', kind: '-', number: 1441 })
  })
  it('locates the first edit in the current file, including a deletion at EOF', () => {
    expect(review('a\nb\nc\n', 'a\nc\n').changes[0]?.target).toBe(2)
    expect(review('a\nb\nc\n', 'a\nb\n').changes[0]?.target).toBe(2)
    expect(review('a\n', '').changes[0]?.target).toBeUndefined()
    expect(review(null, 'new\n').changes[0]?.target).toBe(1)
    expect(review('same\n', 'same\n').changes[0]?.target).toBeUndefined()
  })
})

it('composes syntax spans and character changes without changing the quoted source', () => {
  const { lines } = review('const year = "2025年"', 'const year = "2026年"')
  const marks = characterDiff(lines)
  for (const row of lines) {
    const fragments = reviewFragments(row.text, marks.get(row), [
      { start: 0, end: 5, name: 'hljs-keyword' },
      { start: 13, end: 20, name: 'hljs-string' },
    ])!
    expect(fragments.map((f) => f.text).join('')).toBe(row.text)
    expect(fragments.filter((f) => f.changed).map((f) => f.text)).toEqual([row.kind === '-' ? '5' : '6'])
    expect(fragments[0]).toMatchObject({ text: 'const', syntax: 'hljs-keyword' })
    expect(fragments.at(-1)).toMatchObject({ text: '年"', syntax: 'hljs-string' })
  }
})
