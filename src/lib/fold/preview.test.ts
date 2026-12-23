import { render } from 'svelte/server'
import { expect, it } from 'vitest'
import Changes from './Changes.svelte'
import type { Action } from './feed'
import { previewFile, previewTitle, writePreview } from './preview'

const write: Action = { role: 'tool', depth: 0, name: 'Write' }

it('keeps initial block paths and displays a streamed destination without waiting for content', () => {
  const file = { name: '报告.TS', path: 'D:\\项目\\src\\报告.TS' }
  const initial = { ...write, input: { file_path: file.path }, partial: '{"content":"draft' }
  expect(previewFile(initial, '')).toEqual(file)
  const partial = '{"file_path":"src/\\u62a5告.TS","content":"draft'
  expect(previewFile({ ...write, partial }, 'D:\\项目\\')).toEqual(file)
  expect(previewTitle(write, 'zh', file.name)).toBe('正在写入 报告.TS')
  expect(previewTitle({ ...write, name: 'MultiEdit' }, 'en', file.name)).toBe('Editing 报告.TS')
  expect(previewTitle({ ...write, done: true }, 'en', file.name)).toBe('Wrote 报告.TS')
  expect(previewTitle({ ...write, name: 'Edit', done: true }, 'zh', file.name)).toBe('已编辑 报告.TS')
})

it('never guesses a path from code if the CLI sends content first', () => {
  const partial = '{"content":"\\\"file_path\\\":\\\"example.ts\\\""'
  expect(previewFile({ ...write, partial }, '/workspace')).toBeUndefined()
  const edit = { ...write, name: 'NotebookEdit', partial: partial + ',"notebook_path":"a.ipynb"' }
  expect(previewFile(edit, '/workspace')).toEqual({ name: 'a.ipynb', path: '/workspace/a.ipynb' })
})

it('waits for the end of a streamed path instead of displaying a directory as a filename', () => {
  const partial = '{"content":"draft","path":"src/components'
  expect(previewFile({ ...write, partial }, '/workspace')).toBeUndefined()
  expect(previewFile({ ...write, partial: partial + '/Panel.svelte"' }, '/workspace')).toEqual({
    name: 'Panel.svelte',
    path: '/workspace/src/components/Panel.svelte',
  })
})

it('keeps a split input destination for the status without repeating it above the code', () => {
  const item = {
    ...write,
    input: { file_path: 'D:\\work\\报告.ts' },
    partial: '{"content":"' + 'line\\n'.repeat(76),
  }
  const { body } = render(Changes, { props: { item, lang: 'en', preview: writePreview(item, '') } })
  expect(writePreview(item, '').file?.name).toBe('报告.ts')
  expect(body).not.toContain('报告.ts')
  expect(writePreview(item, '').hidden).toBe(69)
  expect(body).not.toContain('more lines')
})

it.each([
  ['Edit', { file_path: 'src/index.ts', old_string: 'x', new_string: 'y' }, 'index.ts'],
  ['MultiEdit', { file_path: 'src/App.ts', edits: [{ new_string: 'new' }] }, 'App.ts'],
  ['NotebookEdit', { notebook_path: 'out/calc.ipynb', new_source: '1 + 1' }, 'calc.ipynb'],
] as const)('resolves the %s destination even without a more-lines label', (name, input, filename) => {
  const item = { ...write, name, input }
  const { body } = render(Changes, { props: { item, lang: 'zh', preview: writePreview(item, '') } })
  expect(writePreview(item, '').file?.name).toBe(filename)
  expect(body).not.toContain(filename)
  expect(body).not.toContain('另有')
})

it('keeps the newest seven source lines, including intentional blanks, without a phantom EOF row', () => {
  const item = { ...write, input: { content: '0\r\n1\r\n2\r\n3\r\n4\r\n5\r\n\r\n7\r\n8\r\n' } }
  const { body } = render(Changes, { props: { item, lang: 'en', preview: writePreview(item, '') } })
  expect(writePreview(item, '').hidden).toBe(2)
  expect([...body.matchAll(/<code[^>]*>(.*?)<\/code>/g)].map((match) => match[1])).toEqual([
    '2',
    '3',
    '4',
    '5',
    ' ',
    '7',
    '8',
  ])
})
