import { describe, it, expect } from 'vitest'
import {
  chatDetails,
  chatMarkdown,
  findInRows,
  hitIndex,
  labelSession,
  matchesFilters,
  matchingMetadata,
  tagsFrom,
} from './chatLibrary'
import { draftKey, draftRecord, sameFiles } from './drafts'
import type { TimelineRow, ProcessRow } from './fold/turns'
import { reviewDiff, testEvidence, turnEvidence, type ReviewFile } from './fold/review'
import type { Action } from './fold/feed'

const session = {
  id: 'session-5',
  title: 'Baseline',
  cwd: 'D:\\Project A',
  updated: new Date('2026-02-02T14:00:00').getTime(),
  branch: 'work',
}
const edit: Action = {
  role: 'tool',
  name: 'Edit',
  input: { file_path: 'src/export.ts' },
  done: true,
  depth: 0,
  toolUseId: 'e',
}
const test: Action = {
  role: 'tool',
  name: 'Bash',
  input: { command: 'npm test' },
  done: true,
  output: 'Tests  12 passed (12)',
  depth: 0,
  toolUseId: 't',
}
const work: ProcessRow = {
  kind: 'process',
  duration: 9000,
  key: -1,
  rows: [{ kind: 'group', key: 2, actions: [edit, { ...edit, toolUseId: 'e2' }, test] }],
}
const rows: TimelineRow[] = [
  { kind: 'user', key: 1, text: '青柠报表' },
  work,
  { kind: 'assistant', key: 3, text: 'Fixed.' },
]
describe('local library', () => {
  it('preserves metadata search and only adds the local name and tags to the view', () => {
    const tags = tagsFrom('笔记,  #green，Green, 笔记')
    expect(tags).toEqual(['笔记', 'green'])
    chatDetails.set(session.id, { title: 'My chat', tags })
    try {
      const chat = labelSession(session)
      expect(chat.title).toBe('My chat')
      expect(session.title).toBe('Baseline')
      for (const q of ['my work', 'session-5', 'project', 'GREEN', '#笔记'])
        expect(matchingMetadata([chat], q).has(chat.id)).toBe(true)
      const filter = { project: 'd:/project a/', tag: 'green', since: '2026-02-02', until: '2026-02-02' }
      expect(matchesFilters(chat, filter)).toBe(true)
      expect(matchesFilters(chat, { ...filter, until: '2026-02-01' })).toBe(false)
      expect(matchesFilters(chat, { ...filter, project: 'd:/other' })).toBe(false)
      const md = chatMarkdown(chat, rows, 'zh')
      expect(md).toContain('# My chat')
      expect(md).toContain('#笔记 #green')
      expect(md).toContain('青柠报表')
      expect(md).toContain('Fixed.')
      expect(md).not.toContain('npm test')
    } finally {
      chatDetails.delete(session.id)
    }
  })
  it('finds tools and actual error output inside a disclosure', () => {
    expect(findInRows(rows, 'Export.TS', 'en')).toEqual([])
    const hits = findInRows(rows, 'Export.TS', 'en', true)
    expect(hits.map((r) => r.tool)).toEqual(['e', 'e2'])
    expect(hits[0]).toMatchObject({ key: 2, outer: -1, row: 1 })
    expect(findInRows(rows, '青柠', 'zh')[0].row).toBe(0)
    expect(
      findInRows(
        [{ kind: 'group', key: 2, actions: [{ ...test, error: true, output: 'No such file' }] }],
        'such file',
        'en',
        true,
      )[0].tool,
    ).toBe('t')
    expect(findInRows(rows, '12 passed', 'en', true)).toEqual([])
  })
  it('defaults to user prompts and reports even on undated, unfolded transcripts', () => {
    const transcript: TimelineRow[] = [
      { kind: 'user', key: 1, text: '查找 ①' },
      { kind: 'assistant', key: 2, text: '查找 临时说明' },
      { kind: 'group', key: 3, actions: [edit] },
      { kind: 'assistant', key: 4, text: '查找 ②' },
      { kind: 'notice', key: 5, text: '查找 内部提示' },
      { kind: 'user', key: 6, text: '查找 ③' },
      { kind: 'assistant', key: 7, text: '查找 失败', error: true },
    ]
    const results = findInRows(transcript, '查找', 'zh')
    expect(results.map((h) => h.key)).toEqual([1, 4, 6])
    expect(hitIndex(results, { term: '查找', index: 1, target: results[2] })).toBe(2)
    expect(findInRows(transcript, '查找', 'zh', true)).toHaveLength(6)
    expect(findInRows(rows, 'Fixed.', 'en', false, true)).toEqual([])
    expect(findInRows([work, ...rows], 'Fixed.', 'en')[0].key).toBe(3)
  })
  it('separates projects, sessions and provisional drafts, including images and side-only drafts', () => {
    const draft = { id: 'draft:1', cwd: 'D:/Alpha', text: '', side: '', files: [] }
    const key = draftKey(draft.cwd, draft.id)
    expect(key).toBe(draftKey('d:\\alpha\\', 'draft:1'))
    expect(key).not.toBe(draftKey('D:/Beta', draft.id))
    expect(key).not.toBe(draftKey(draft.cwd, 'draft:2'))
    expect(draftRecord(draft, '', 1)).toBeUndefined()
    expect(draftRecord({ ...draft, side: 'Side text' }, '', 1)?.title).toBe('Side text')
    const files = [{ name: 'shot.png', data: 'image' }]
    const meta = draftRecord({ ...draft, files }, '', 2)
    expect(meta?.count).toBe(1)
    expect(meta).not.toHaveProperty('files')
    expect(sameFiles(files, [{ ...files[0], data: 'another' }])).toBe(false)
  })
})
describe('turn review', () => {
  it('counts project paths once across repeated relative and absolute edits', () => {
    const actions = ['./src/export.ts', 'd:/project a/SRC/export.ts', 'other/export.ts'].map(
      (file_path, i) => ({
        ...edit,
        toolUseId: 'edit' + i,
        input: { file_path },
      }),
    )
    const evidence = turnEvidence(
      { ...work, rows: [{ kind: 'group', key: 2, actions }] },
      'en',
      session.cwd,
    )
    expect(evidence.fallback.map((file) => file.calls)).toEqual([['edit0', 'edit1'], ['edit2']])
  })
  it('merges the main turn, ignoring failed calls and subagent tools', () => {
    const result = turnEvidence(work, 'en')
    expect(result.calls).toEqual(['e', 'e2'])
    expect(result.fallback).toHaveLength(1)
    expect(result.tests[0].passed).toBe(12)
    const mock: ProcessRow = {
      ...work,
      rows: [
        {
          kind: 'group',
          key: 4,
          actions: [
            { ...edit, depth: 1 },
            { ...edit, error: true },
            { ...edit, done: false },
          ],
        },
      ],
    }
    expect(turnEvidence(mock, 'zh').calls).toEqual([])
  })
  it('does not treat a description, failed command or intermediate tool as a test pass', () => {
    expect(
      testEvidence({ ...test, input: { command: 'echo 12 passed', description: 'Run tests' } }, 'en'),
    ).toBeUndefined()
    expect(testEvidence({ ...test, done: false }, 'en')).toBeUndefined()
    expect(testEvidence({ ...test, error: true }, 'en')).toMatchObject({ failed: true, passed: 0 })
    expect(testEvidence({ ...test, output: 'Tests 1 failed | 12 passed' }, 'en')).toMatchObject({
      failed: true,
      passed: 0,
    })
    expect(testEvidence({ ...test, output: '' }, 'en')?.passed).toBe(0)
  })
  it('keeps original and current line numbers with bounded context and no fabricated baseline', () => {
    const file: ReviewFile = {
      calls: ['a', 'b'],
      created: false,
      path: 'a.ts',
      status: 'ready',
      before: 'one\ntwo\nold\n',
      after: 'one\ntwo\nnew\nextra\n',
    }
    const diff = reviewDiff(file)!
    expect([diff.added, diff.removed]).toEqual([2, 1])
    expect(diff.lines.filter((line) => line?.kind !== ' ').map((l) => l?.number)).toEqual([3, 3, 4])
    expect(reviewDiff({ ...file, before: null })).toBeUndefined()
    expect(reviewDiff({ ...file, before: null, created: true })?.added).toBe(4)
  })
})
