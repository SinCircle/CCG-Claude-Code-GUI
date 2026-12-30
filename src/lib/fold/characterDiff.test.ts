import { expect, it } from 'vitest'
import { render } from 'svelte/server'
import { characterDiff } from './characterDiff'
import { changeLines } from './detail'
import { reviewDiff } from './review'
import { writePreview } from './preview'
import type { Action } from './feed'
import Changes from './Changes.svelte'

function edit(old_string: string, new_string: string): Action {
  return {
    role: 'tool',
    depth: 0,
    name: 'Edit',
    input: { file_path: 'demo.ts', old_string, new_string },
  }
}

function changed(old: string, next: string) {
  const lines = changeLines(edit(old, next))
  const marks = characterDiff(lines)
  return lines.map((line) => {
    const spans = marks.get(line)
    if (spans) expect(spans.map((p) => p.text).join('')).toBe(line.text)
    return spans?.filter((p) => p.changed).map((p) => p.text) ?? []
  })
}

it('isolates multiple word-internal edits and leaves matching punctuation alone', () => {
  expect(changed('学期总结 2025年，旧版。', '学年总结 2026年，新版。')).toEqual([
    ['期', '5', '旧'],
    ['年', '6', '新'],
  ])
  expect(changed('if (i < 10) return false', 'if (i <= 10) return false')).toEqual([[], ['=']])
  expect(changed('书本里夹着夹着一片叶子', '书本里夹着一片叶子')).toEqual([['夹着'], []])
  expect(changed('a  b', 'a b')).toEqual([[' '], []])
})

it('does not bisect combining marks, skin tones, or joined emoji', () => {
  expect(changed('cafe\u0301 👩🏽‍💻 ok', 'cafe\u0300 👨🏼‍💻 ok')).toEqual([
    ['e\u0301', '👩🏽‍💻'],
    ['e\u0300', '👨🏼‍💻'],
  ])
})

it('handles line breaks and the compact preview cutoff without pairing unrelated edits', () => {
  expect(changed('今天读好书', '今天\n读新书')).toEqual([['好'], [], ['新']])
  const lines = changeLines(edit('甲1\r\n乙2\r\n尾', '甲3\r\n乙4\r\n尾'))
  const marks = characterDiff(lines, 2)
  expect(marks.get(lines[2])?.at(-1)).toEqual({ text: '3', changed: true })
  expect(marks.get(lines[3])?.at(-1)).toEqual({ text: '4', changed: true })
  const independent = changeLines({
    role: 'tool',
    depth: 0,
    name: 'MultiEdit',
    input: {
      edits: [
        { old_string: 'a1', new_string: '' },
        { old_string: '', new_string: 'a2' },
      ],
    },
  })
  expect(characterDiff(independent).size).toBe(0)
  expect(characterDiff(changeLines(edit('', 'new file'))).size).toBe(0)
  expect(characterDiff(changeLines(edit('x'.repeat(30000), 'y'.repeat(30000)))).size).toBe(0)
})

it('preserves plain text, context, and source line numbers in the review', () => {
  const diff = reviewDiff({
    path: 'a',
    calls: ['a'],
    before: 'same\n温度 25°C\n',
    after: 'same\n温度 26°C\n',
    created: false,
    status: 'ready',
  })!
  const snapshot = structuredClone(diff)
  const marks = characterDiff(diff.lines)
  expect(
    [...marks.values()]
      .flat()
      .filter((s) => s.changed)
      .map((s) => s.text),
  ).toEqual(['5', '6'])
  expect(diff).toEqual(snapshot)
  expect(diff.lines.map((l) => l?.number)).toEqual([1, 2, 2])
})

it('renders escaped highlights in the compact and expanded previews', () => {
  const item = edit('值为 <i>红色</i>', '值为 <i>蓝色</i>')
  for (const preview of [undefined, writePreview(item, '')]) {
    const { body } = render(Changes, { props: { item, preview, lang: 'zh' } })
    expect(body).not.toContain('<i>')
    expect([...body.matchAll(/<mark\b[^>]*>([^<]+)<\/mark>/g)].map((m) => m[1])).toEqual(['红', '蓝'])
  }
})
