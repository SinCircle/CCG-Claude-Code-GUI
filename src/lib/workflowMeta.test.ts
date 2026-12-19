import { describe, expect, it } from 'vitest'
import { workflowMeta } from './workflowMeta'
import { currentTitle, summarize, target, toolInput, toolReceipt } from './fold/detail'
import type { Action } from './fold/feed'

// Shape observed from the local CLI's Workflow call, including phase details
// and a line break instead of a semicolon before the first phase.
const script = `export const meta = { name: 'ccg-smoke', description: 'Compare two sample labels', phases: [{title:'Inspect',detail:'Review both labels'},{title:'Summarize',detail:'Combine the results'}] }
phase('Inspect')
const labels = await parallel(['A','B'].map(label => () => agent(label)))
phase('Summarize')
return labels.join(', ')`
const action: Action = { name: 'Workflow', role: 'tool', depth: 0, input: { script } }
const blank = { name: '', description: '', phases: [] }

describe('Workflow metadata', () => {
  it('keeps real phase titles in order, without deriving names from the executable body', () => {
    expect(workflowMeta({ script })).toEqual({
      name: 'ccg-smoke',
      description: 'Compare two sample labels',
      phases: ['Inspect', 'Summarize'],
    })
  })
  it('handles comments, quoted keys, literal escapes and trailing commas', () => {
    const script = `/* header */ export const meta = {
      "name": "Test \\u{1F331}",
      description: 'What\\'s {here}? // literal',
      // Metadata for this run
      phases: ['检查', { title: 'Compare, then } merge', detail: null }, {name:'Wrap up'},],
      extra: { retries: 2, keep: true },
    }; throw new Error('never executed')`
    expect(workflowMeta({ script })).toEqual({
      name: 'Test 🌱',
      description: "What's {here}? // literal",
      phases: ['检查', 'Compare, then } merge', 'Wrap up'],
    })
  })
  it('uses the selected file ahead of inline code or a name, without reading it', () => {
    expect(
      workflowMeta({
        scriptPath: 'C:\\workflows\\scripts\\ccg-smoke-wf_6ca5adb7-075.js',
        name: 'ignored',
        script,
      }),
    ).toEqual({ ...blank, name: 'ccg-smoke' })
    expect(workflowMeta({ scriptPath: '/workflows/调用检索.mjs' }).name).toBe('调用检索')
    expect(
      workflowMeta({ name: 'review', description: 'ignored by the CLI', title: 'ignored' }),
    ).toEqual({ ...blank, name: 'review' })
  })
  it('rejects dynamic or malformed declarations and never executes code', () => {
    for (const source of [
      'export const meta = { name: fn() }',
      "export const meta = {name:'visible', ...more}",
      "export const meta = {name:'visible', ['computed']:false}",
      "export const meta = {name:'visible', name:'duplicate'}",
      "export const meta = {name:'visible'} && other",
      'export const meta = { name: `dynamic ${globalThis.__ccgExecuted = true}` }',
      "export const meta = { name: 'unfinished', phases: [",
      "const x = 'export const meta = {name: 1}'",
      "export const meta = { name: 'too deep', other: " + '['.repeat(200) + ']'.repeat(200) + '}',
    ])
      expect(workflowMeta({ script: source })).toEqual(blank)
    expect((globalThis as any).__ccgExecuted).toBeUndefined()
    expect(workflowMeta({ script: "export const meta = { __proto__: {name:'hidden'} }" })).toEqual(blank)
    expect(workflowMeta(null)).toEqual(blank)
  })
})

describe('Workflow fold labels', () => {
  it('names the workflow while streaming, and counts multiple workflows in mixed folds', () => {
    const partial = { ...action, input: undefined, partial: JSON.stringify({ script }).slice(0, -8) }
    expect(target(partial, toolInput(partial))).toBe('ccg-smoke')
    expect(currentTitle(action, 'zh')).toBe('正在启动工作流 ccg-smoke')
    expect(summarize([action], 'en').caption).toBe('Workflow · ccg-smoke')
    expect(summarize([action, action, { ...action, name: 'Read' }], 'zh').caption).toContain(
      '2 个工作流',
    )
    expect(target({ ...action, input: { script: 'await agent()' }, progress: 'raw script' })).toBe('')
  })
  it('distinguishes launch receipts from real results or errors and suppresses synthetic skill docs', () => {
    const receipt =
      'Workflow launched in background. Task ID: wd1kq80l1\nSummary: Compare two sample labels\nTranscript dir: some/path\nScript file: source.js'
    expect(toolReceipt(action, receipt, 'zh')).toBe('已在后台启动')
    expect(toolReceipt(action, 'A, B', 'en')).toBe('A, B')
    expect(toolReceipt({ ...action, error: true }, receipt, 'en')).toBe(receipt)
    expect(
      toolReceipt({ ...action, name: 'Skill' }, '# Workflow authoring reference\nInstructions', 'zh'),
    ).toBe('已加载工作流说明')
  })
})
