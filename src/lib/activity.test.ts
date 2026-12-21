import { elapsedLabel } from './taskTime'
import { expect, it } from 'vitest'
import { ActivityList, activityDetail, sessionActivity } from './activity'
import { agentRows, updateTasks } from './agents'
import { liveAction, liveCaption } from './fold/detail'
import type { Group } from './fold/feed'
import { JobIndex } from './jobs'

function tool(id: string, name: string, description: string, command: string) {
  return {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name, input: { description, command } }] },
  }
}
const start = (id: string, task_type = 'local_bash') => ({
  subtype: 'task_started',
  task_id: id,
  tool_use_id: id,
  task_type,
})

it('omits only a matching command caption while keeping both background targets', () => {
  const title = 'Start preview server'
  const events = [
    tool('first', 'Bash', title, 'npm run dev'),
    tool('second', 'PowerShell', title, 'pwsh start.ps1'),
  ]
  const tasks = [
    { ...start('job1'), tool_use_id: 'first' },
    { ...start('job2'), tool_use_id: 'second' },
  ].reduce(updateTasks, {})
  const rows = sessionActivity(tasks, new JobIndex().update(events, tasks), [], '')
  const group: Group = {
    key: 1,
    kind: 'group',
    actions: [
      {
        role: 'tool',
        depth: 0,
        name: 'Bash',
        toolUseId: 'first',
        input: { description: title },
        done: true,
      },
      { role: 'tool', depth: 0, name: 'PowerShell', toolUseId: 'second', input: {} },
    ],
  }
  // The next command has started but its description has not arrived yet.
  const held = liveCaption(group, liveAction(group)!, 'en', '')
  expect(held.item.toolUseId).toBe('first')
  expect(rows.map((row) => activityDetail(row, held))).toEqual([title, ''])
  expect(rows.map((row) => row.target)).toEqual(['job2', 'job1'])
  const command = rows[1]
  expect(activityDetail(command, { ...held, label: 'Check preview server' })).toBe(title)
  expect(activityDetail(command, { ...held, label: 'Start  preview server' })).toBe('')
  expect(activityDetail(command, { item: {}, label: title })).toBe(title)
  expect(activityDetail({ ...command, category: 'monitor' }, held)).toBe(title)
  expect(activityDetail(command)).toBe(title)
})

it('updates the originating call without resetting the visibility delay', () => {
  const list = new ActivityList()
  const job = { key: 'job:1', category: 'commands', detail: 'Test', target: '1' } as const
  list.update([job], 0)
  list.update([job], 120)
  expect(list.update([{ ...job, toolUseId: 'call1' }], 130)).toBe(0)
  expect(list.rows[0].toolUseId).toBe('call1')
})

it('separates checklist, non-shell tasks, background commands and monitors after tool matching', () => {
  const events = [
    tool('a', 'Monitor', 'Watch build logs', 'tail -f /tmp/log'),
    tool('b', 'Bash', 'Start preview server', 'npm run preview'),
    tool('c', 'PowerShell', 'Run integration tests', 'pwsh test.ps1'),
  ]
  const index = new JobIndex()
  let tasks = [start('a'), start('b'), start('c'), start('d', 'remote_job')].reduce(updateTasks, {})
  const rows = sessionActivity(
    tasks,
    index.update(events, tasks),
    [
      { id: '1', subject: 'Check types', status: 'completed' },
      { id: '2', subject: 'Launch app', status: 'pending' },
      { id: '3', subject: 'Test changes', activeForm: 'Testing changes', status: 'in_progress' },
    ],
    '',
  )
  expect(rows.filter((r) => r.category === 'tasks')).toMatchObject([
    { key: 'checklist:2', checklistId: '2', detail: 'Launch app' },
    { key: 'checklist:3', checklistId: '3', detail: 'Testing changes' },
    { key: 'job:d', target: 'd' },
  ])
  expect(rows.filter((r) => r.category === 'commands')).toMatchObject([
    { target: 'c', detail: 'Run integration tests' },
    { target: 'b', detail: 'Start preview server' },
  ])
  expect(rows.find((r) => r.category === 'monitor')).toMatchObject({
    target: 'a',
    detail: 'Watch build logs',
  })
  tasks = updateTasks(tasks, { subtype: 'task_updated', task_id: 'c', status: 'paused' })
  tasks = updateTasks(tasks, { subtype: 'task_notification', task_id: 'a', status: 'completed' })
  const next = sessionActivity(tasks, index.update(events, tasks), [], '')
  expect(next.filter((r) => r.category === 'commands')).toMatchObject([
    { target: 'b', detail: 'Start preview server' },
  ])
  expect(next.some((r) => r.category === 'monitor')).toBe(false)
})

it('retains counts without exposing raw shell sources, paths, output or side questions', () => {
  const events = [
    tool('a', 'Bash', 'sleep 30', 'sleep 30'),
    tool('b', 'PowerShell', 'Check C:\\work\\private.txt', 'Get-Content private.txt'),
  ]
  const tasks = [
    start('a'),
    start('b'),
    { ...start('c'), description: 'npm run dev', summary: 'log' },
  ].reduce(updateTasks, {})
  const rows = sessionActivity(tasks, new JobIndex().update(events, tasks), [], 'Private question')
  expect(rows.map((r) => r.category)).toEqual(['commands', 'commands', 'commands', 'question'])
  expect(rows.every((r) => r.detail === '')).toBe(true)
})

it('keeps each description short and single-line even before messages arrive', () => {
  const tasks = updateTasks(
    {},
    {
      ...start('cmd'),
      description: '启动预览服务\nnpm run dev',
    },
  )
  const items = [
    { id: '1', subject: 'Ignored', status: 'completed' },
    { id: '2', subject: 'Test '.repeat(40), status: 'pending' },
  ] as const
  const rows = sessionActivity(tasks, new JobIndex().update([], tasks), items, '')
  expect(rows).toHaveLength(2)
  expect(rows.find((r) => r.category === 'commands')?.detail).toBe('启动预览服务')
  const task = rows.find((r) => r.category === 'tasks')!
  expect(task.detail.length).toBeLessThanOrEqual(72)
  expect(task.detail.endsWith('…')).toBe(true)
})

it('tracks active snapshots without leaking workflow members or reviving completed tasks', () => {
  const tasks = updateTasks(
    {},
    {
      subtype: 'background_tasks_changed',
      tasks: [
        { ...start('a', 'local_workflow'), description: 'Review sources' },
        { ...start('b', 'local_agent'), workflow_run_id: 'wf1', description: 'Worker' },
        { ...start('c', 'local_agent'), description: 'Check results' },
        { ...start('d'), status: 'completed' },
      ],
    },
  )
  const index = new JobIndex()
  const rows = sessionActivity(tasks, index.update([], tasks), [], '')
  expect(rows).toMatchObject([
    { category: 'workflows', target: 'a', detail: 'Review sources' },
    { category: 'agents', target: 'c', name: 'Check results', detail: '' },
  ])
  const ended = updateTasks(tasks, { subtype: 'background_tasks_changed', tasks: [] })
  const after = sessionActivity(ended, index.update([], ended), [], '')
  expect(after).toEqual([])
})

it('keeps distinct targets when titles and checklist IDs collide', () => {
  const tasks = ['1', '2', '3', '4']
    .map((id) => ({
      ...start(id, 'remote_job'),
      description: 'Collect results',
    }))
    .reduce(updateTasks, {})
  const rows = sessionActivity(
    tasks,
    new JobIndex().update([], tasks),
    [{ id: '1', subject: 'Collect results', status: 'pending' }],
    '',
  )
  expect(rows.every((row) => row.category === 'tasks')).toBe(true)
  expect(new Set(rows.map((row) => row.key)).size).toBe(5)
  expect(rows.map((row) => row.target)).toEqual([undefined, '4', '3', '2', '1'])
  expect(rows.filter((row) => row.checklistId).map((row) => row.checklistId)).toEqual(['1'])
})

it('holds each new item for 120ms, removes it immediately and ignores token-only updates', () => {
  const list = new ActivityList()
  const source = (ids: string[], tokens = 0) => {
    const tasks = ids
      .map((id) => ({
        ...start(id, 'local_agent'),
        description: 'Inspect tests',
        usage: { total_tokens: tokens },
      }))
      .reduce(updateTasks, {})
    return sessionActivity(tasks, [], [], '')
  }
  expect(list.update(source(['a', 'brief']), 0)).toBe(120)
  expect(list.update(source(['a', 'brief'], 8), 80)).toBe(40)
  expect(list.rows).toHaveLength(0)
  list.update(source(['a']), 110)
  expect(list.update(source(['a']), 120)).toBe(0)
  const initial = list.rows
  expect(initial.map((row) => row.target)).toEqual(['a'])
  expect(list.update(source(['a', 'b'], 200), 150)).toBe(120)
  expect(list.update(source(['a', 'b'], 300), 260)).toBe(10)
  expect(list.rows).toBe(initial)
  list.update(source(['a', 'b']), 270)
  expect(list.rows.map((row) => row.target)).toEqual(['a', 'b'])
  list.update(source(['b']), 271)
  expect(list.rows.map((row) => row.target)).toEqual(['b'])
  expect(list.update(source(['a', 'b']), 273)).toBe(120)
})

it('keeps a changing task slot steady for at most one visibility delay', () => {
  const list = new ActivityList()
  const row = (key: string) => [{ key, category: 'agents' as const, detail: key }]
  list.update(row('a'), 0)
  list.update(row('a'), 120)
  expect(list.update(row('b'), 200)).toBe(120)
  expect(list.rows[0].key).toBe('a')
  expect(list.update(row('c'), 260)).toBe(60)
  expect(list.update(row('c'), 320)).toBe(60)
  expect(list.rows).toEqual([])
  list.update(row('c'), 380)
  expect(list.rows[0].key).toBe('c')
  list.update([], 390)
  expect(list.rows).toEqual([])
})

it('joins the named agent and its live child action without exposing a command or a path', () => {
  const index = new JobIndex()
  const events = [
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'Agent',
            id: 'a',
            input: { name: 'Reviewer', description: 'Check docs' },
          },
          {
            type: 'tool_use',
            name: 'Agent',
            id: 'b',
            input: { name: 'Editor', description: 'Check docs' },
          },
        ],
      },
    },
    {
      type: 'assistant',
      parent_tool_use_id: 'a',
      message: {
        content: [
          { type: 'tool_use', name: 'Read', id: 'read', input: { file_path: '/project/notes.md' } },
        ],
      },
    },
    { ...tool('bash', 'Bash', 'Run the checks', 'node test.js'), parent_tool_use_id: 'b' },
  ]
  const tasks = [start('a', 'local_agent'), start('b', 'local_agent')].reduce(updateTasks, {})
  const rows = sessionActivity(tasks, index.update(events, tasks), [], '', index, 'en')
  expect(rows).toMatchObject([
    { name: 'Reviewer', detail: 'Reading notes.md' },
    { name: 'Editor', detail: 'Run the checks' },
  ])
  const next = sessionActivity(tasks, index.update([], tasks), [], '', index, 'zh')
  expect(next[0].name).toBeUndefined()
  expect(next[1].detail).toBe('')
})

it('keeps unnamed agents on their launch title when progress changes and never promotes a type', () => {
  const initial = {
    ...start('a', 'local_agent'),
    name: 'general-purpose',
    subagent_type: 'general-purpose',
    description: '检查文档',
  }
  const tasks = updateTasks(updateTasks({}, initial), {
    subtype: 'task_progress',
    task_id: 'a',
    description: '核对脚注',
  })
  expect(sessionActivity(tasks, [], [], '')).toMatchObject([{ name: '检查文档', detail: '核对脚注' }])
  expect(agentRows([], tasks, [], true)).toMatchObject([{ title: '检查文档', progress: '核对脚注' }])
  const missing = updateTasks({}, { ...initial, description: 'general-purpose' })
  const row = sessionActivity(missing, [], [], '')[0]
  expect(row.name).toBeUndefined()
  expect(row.detail).toBe('')
})

it('joins a snapshot without tool_use_id via child events and archived launch receipts', () => {
  const index = new JobIndex()
  const invoke = (id: string, name: string) => ({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id,
          name: 'Agent',
          input: { name, description: 'Review docs', subagent_type: 'general-purpose' },
        },
      ],
    },
  })
  const events = [
    invoke('a', 'Reviewer'),
    invoke('b', 'Editor'),
    {
      ...tool('check', 'Bash', 'Check footnotes', 'npm test'),
      parent_tool_use_id: 'a',
      agent_id: 'task1',
    },
    {
      type: 'user',
      agentId: 'task2',
      message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: 'Done' }] },
    },
  ]
  const tasks = updateTasks(
    {},
    {
      subtype: 'background_tasks_changed',
      tasks: ['task1', 'task2'].map((task_id) => ({
        task_id,
        task_type: 'local_agent',
        description: 'Review docs',
        subagent_type: 'general-purpose',
      })),
    },
  )
  expect(sessionActivity(tasks, index.update(events, tasks), [], '', index)).toMatchObject([
    { name: 'Reviewer', detail: 'Check footnotes' },
    { name: 'Editor', detail: 'Review docs' },
  ])
  expect(agentRows(events, tasks, [], true).map((row) => row.name)).toEqual(['Reviewer', 'Editor'])
  const changed = sessionActivity(tasks, index.update([], tasks), [], '', index)
  expect(changed.every((row) => row.name === 'Review docs' && row.detail === '')).toBe(true)
})

it('recovers a launch title from a child message after compaction', () => {
  const tasks = updateTasks(
    {},
    {
      subtype: 'background_tasks_changed',
      tasks: [
        {
          task_id: 'child',
          task_type: 'local_agent',
          subagent_type: 'general-purpose',
        },
      ],
    },
  )
  const events = [
    {
      ...tool('check', 'Bash', 'Check footnotes', 'npm test'),
      parent_tool_use_id: 'missing',
      agent_id: 'child',
      task_description: 'Review docs',
    },
  ]
  const index = new JobIndex()
  expect(sessionActivity(tasks, index.update(events, tasks), [], '', index)).toMatchObject([
    { name: 'Review docs', detail: 'Check footnotes' },
  ])
  expect(agentRows(events, tasks, [], true)).toMatchObject([{ title: 'Review docs' }])
})

it('formats the most recent elapsed time without adding cumulative samples', () => {
  const sample = { started: 1000, usage: { duration_ms: 12500 } }
  expect(elapsedLabel(sample, 8100)).toBe('12s')
  expect(elapsedLabel(sample, 67000)).toBe('1m 6s')
  expect(elapsedLabel(sample)).toBe('12s')
  expect(elapsedLabel({})).toBe('')
})
