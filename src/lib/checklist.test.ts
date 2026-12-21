import { describe, expect, it } from 'vitest'
import { checklist, ChecklistIndex, currentChecklist } from './checklist'

const use = (id: string, name: string, input: object) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
})
const result = (id: string, content: unknown, is_error = false) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] },
})
const create = (id: string, subject: string) => [
  use('c' + id, 'TaskCreate', { subject, description: 'Details', activeForm: 'Writing' }),
  result('c' + id, 'Task #' + id + ' created successfully: ' + subject),
]

describe('main-thread checklist', () => {
  it('rebuilds successful JSONL receipts, resolves blockers in both directions and deletes items', () => {
    const rows = [
      ...create('1', 'Build'),
      ...create('2', 'Test'),
      use('u', 'TaskUpdate', { taskId: '1', status: 'in_progress', addBlocks: ['2'], owner: 'Sam' }),
      result('u', 'Updated task #1 owner, status, blocks'),
      use('v', 'TaskUpdate', { taskId: '2', addBlockedBy: ['1'] }),
      result('v', [{ type: 'text', text: 'Updated task #2 blockedBy' }]),
    ]
    expect(checklist(rows)).toMatchObject([
      { id: '1', subject: 'Build', status: 'in_progress', owner: 'Sam', activeForm: 'Writing' },
      { id: '2', subject: 'Test', status: 'pending', blockedBy: ['1'] },
    ])
    rows.push(
      use('w', 'TaskUpdate', { taskId: '1', status: 'completed' }),
      result('w', 'Updated task #1 status'),
    )
    expect(checklist(rows)[1].blockedBy).toEqual([])
    rows.push(
      use('x', 'TaskUpdate', { taskId: '2', status: 'deleted' }),
      result('x', 'Updated task #2 deleted'),
    )
    expect(checklist(rows).map((t) => t.id)).toEqual(['1'])
  })

  it('uses actual structured IDs, status changes and list snapshots over stale input', () => {
    const rows = [
      use('a', 'TaskCreate', { subject: 'old', activeForm: 'Building' }),
      {
        ...result('a', ''),
        tool_use_result: { task: { id: '9', subject: 'Build', description: 'App' } },
      },
      use('b', 'TaskUpdate', { taskId: '9', status: 'pending' }),
      {
        ...result('b', ''),
        toolUseResult: { success: true, taskId: '9', statusChange: { to: 'in_progress' } },
      },
    ]
    expect(checklist(rows)).toMatchObject([{ id: '9', subject: 'Build', status: 'in_progress' }])
    const task = { id: '9', subject: 'Rebuild', status: 'completed', owner: 'Q Team', blockedBy: [] }
    expect(
      checklist([
        ...rows,
        use('l', 'TaskList', {}),
        { ...result('l', ''), tool_use_result: { tasks: [task] } },
      ]),
    ).toEqual([{ ...task, activeForm: 'Building', description: 'App' }])
  })

  it('restores text-only TaskList snapshots, including owners and multiple blockers', () => {
    const rows = [
      ...create('1', 'Build (Web)'),
      ...create('4', 'Removed'),
      use('l', 'TaskList', {}),
      result('l', '#1 [in_progress] Build (Web)\n#2 [pending] Review (Q Team) [blocked by #1, #3]'),
    ]
    expect(checklist(rows)).toMatchObject([
      { id: '1', subject: 'Build (Web)', description: 'Details', status: 'in_progress' },
      { id: '2', subject: 'Review', owner: 'Q Team', blockedBy: ['1', '3'] },
    ])
    expect(checklist([...rows, use('u', 'TaskList', {}), result('u', 'Unrecognized')])).toHaveLength(2)
    expect(checklist([...rows, use('e', 'TaskList', {}), result('e', 'No tasks found')])).toEqual([])
  })

  it('ignores duplicates, failed and unfinished calls and foreign subagent updates', () => {
    const first = create('8', 'Prepare')
    const update = use('u', 'TaskUpdate', { taskId: '8', subject: 'Updated' })
    const receipt = result('u', 'Updated task #8 subject')
    const rows = [
      ...first,
      update,
      receipt,
      ...first,
      receipt,
      use('p', 'TaskUpdate', { taskId: '8', status: 'completed' }),
      { ...result('p', 'Updated task #8 status'), parent_tool_use_id: 'other' },
      use('n', 'TaskUpdate', { taskId: '8', status: 'deleted' }),
      { ...result('n', 'Task not found'), tool_use_result: { success: false, error: 'Task not found' } },
      use('e', 'TaskCreate', { subject: 'Denied' }),
      result('e', 'Task #9 created successfully: Denied', true),
      use('pending', 'TaskCreate', { subject: 'Not yet' }),
      ...create('2', 'Child').map((row) => ({ ...row, isSidechain: true })),
      ...create('3', 'Child').map((row) => ({ ...row, parent_tool_use_id: 'parent' })),
      ...create('4', 'Child').map((row) => ({ ...row, agentId: 'child' })),
    ]
    expect(checklist(rows)).toMatchObject([{ id: '8', subject: 'Updated', status: 'pending' }])
  })

  it('treats each accepted legacy TodoWrite as a full replacement, including an empty list', () => {
    const todo = { content: 'Check', activeForm: 'Checking', status: 'in_progress' }
    const initial = [
      use('a', 'TodoWrite', { todos: [todo, { content: 'Save', status: 'pending' }] }),
      result('a', 'Todos have been modified successfully.'),
      use('b', 'TodoWrite', { todos: [] }),
      result('b', '<tool_use_error>Denied</tool_use_error>', true),
    ]
    expect(checklist(initial)).toMatchObject([
      { id: '1', subject: 'Check', activeForm: 'Checking', status: 'in_progress' },
      { id: '2', subject: 'Save', status: 'pending' },
    ])
    const done = [
      ...initial,
      use('c', 'TodoWrite', { todos: [] }),
      { ...result('c', ''), toolUseResult: { newTodos: [{ ...todo, status: 'completed' }] } },
    ]
    expect(checklist(done)).toMatchObject([{ id: '1', subject: 'Check', status: 'completed' }])
    expect(
      checklist([
        ...done,
        use('d', 'TodoWrite', { todos: [] }),
        result('d', 'Todos have been modified successfully.'),
      ]),
    ).toEqual([])
  })
})

it('reuses checklist rows across stream frames and resets cleanly on conversation changes', () => {
  const index = new ChecklistIndex()
  const events = create('1', 'Check')
  const initial = index.update(events)
  const more = [...events, { type: 'stream_event' }]
  expect(index.update(more)).toBe(initial)
  const complete = index.update([
    ...more,
    use('u', 'TaskUpdate', { taskId: '1', status: 'completed' }),
    result('u', 'Updated task #1 status'),
  ])
  expect(initial[0].status).toBe('pending')
  expect(complete[0].status).toBe('completed')
  expect(index.update(create('1', 'Review'))[0].subject).toBe('Review')
  expect(index.update([])).toEqual([])
})

it('times only active work and preserves the start through refreshed snapshots', () => {
  const receipt = (id: string, ms: number) => ({
    ...result(id, 'Updated task #1 status'),
    timestamp: new Date(ms).toISOString(),
  })
  const running = [
    ...create('1', 'Read notes'),
    use('r', 'TaskUpdate', { taskId: '1', status: 'in_progress' }),
    receipt('r', 1000),
    use('l', 'TaskList', {}),
    { ...result('l', '#1 [in_progress] Read notes'), ccgReceivedAt: 2000 },
  ]
  const items = checklist(running)
  expect(items[0].started).toBe(1000)
  expect(currentChecklist(items, 500)).toBe(items)
  expect(currentChecklist(items)[0].started).toBeUndefined()
  expect(currentChecklist(items, 3100)[0].started).toBeUndefined()
  expect(items[0].started).toBe(1000)
  const done = checklist([
    ...running,
    use('f', 'TaskUpdate', { taskId: '1', status: 'completed' }),
    receipt('f', 4400),
  ])[0]
  expect(done.duration_ms).toBe(3400)
  expect(done.started).toBeUndefined()
})
