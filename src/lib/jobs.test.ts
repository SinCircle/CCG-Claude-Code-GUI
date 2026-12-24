import { expect, it } from 'vitest'
import { JobIndex } from './jobs'
import { updateTasks } from './agents'

function tool(id: string, name: string) {
  return {
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', id, name, input: { description: 'Check project', command: 'echo READY' } },
      ],
    },
  }
}
const start = { subtype: 'task_started', task_type: 'local_bash', task_id: 'job1', tool_use_id: 'one' }
it.each(['PowerShell', 'Bash'])('distinguishes a tracked %s from a detached command', (name) => {
  const index = new JobIndex()
  const events = [tool('one', name)]
  let tasks = updateTasks({}, { ...start, is_backgrounded: false })
  const current = () => index.update(events, tasks)[0]
  expect(current()).toMatchObject({ shell: true, live: true, background: false })
  tasks = updateTasks(tasks, { subtype: 'task_progress', task_id: 'job1', summary: 'Counting' })
  expect(current().background).toBe(false)
  tasks = updateTasks(tasks, {
    subtype: 'background_tasks_changed',
    tasks: [{ task_id: 'job1', task_type: 'local_bash' }],
  })
  expect(current()).toMatchObject({ toolUseId: 'one', background: true })
  tasks = updateTasks(tasks, { subtype: 'background_tasks_changed', tasks: [] })
  expect(current().state).not.toBe('running')
  tasks = updateTasks({}, { ...start, is_backgrounded: true })
  expect(current().background).toBe(true)
})

it('keeps native Monitor, shell and agents separate even when titles and task types coincide', () => {
  const index = new JobIndex()
  const events = [tool('one', 'Monitor'), tool('two', 'Bash'), tool('three', 'Agent')]
  let tasks = updateTasks({}, start)
  tasks = updateTasks(tasks, { ...start, task_id: 'job2', tool_use_id: 'two' })
  tasks = updateTasks(tasks, {
    ...start,
    task_id: 'job3',
    tool_use_id: 'three',
    task_type: 'local_agent',
  })
  const first = index.update(events, tasks)
  expect(first).toMatchObject([
    { id: 'job2', monitor: false, state: 'running' },
    { id: 'job1', monitor: true, state: 'running' },
  ])
  tasks = updateTasks(tasks, { subtype: 'task_notification', task_id: 'job1', status: 'completed' })
  expect(index.update(events, tasks)[1]).toMatchObject({ id: 'job1', monitor: true, state: 'completed' })
})

it('reconstructs saved monitor events without making a live task or revealing paths', () => {
  const index = new JobIndex()
  const events: any[] = [
    tool('one', 'Monitor'),
    {
      type: 'user',
      tool_use_result: { taskId: 'j' },
      message: { content: [{ type: 'tool_result', tool_use_id: 'one' }] },
    },
  ]
  const notice = (body: string) => ({
    type: 'user',
    message: { content: '<task-notification>\n<task-id>j</task-id>\n' + body + '</task-notification>' },
  })
  expect(index.update(events, {})).toMatchObject([{ live: false, monitor: true, state: 'history' }])
  events.push(notice('<event>One</event>'), notice('<event>Two</event>'))
  expect(index.update(events, {})[0].output).toBe('One\nTwo')
  events.push(notice('<status>completed</status><output-file>secret.txt</output-file>'))
  expect(index.update(events, {})).toMatchObject([
    { live: false, state: 'completed', output: 'One\nTwo' },
  ])
  expect(index.update([tool('one', 'Bash')], {})).toEqual([])
})

it('links a shell snapshot without a tool ID by its launch receipt, without reviving history', () => {
  const index = new JobIndex()
  const events = [
    tool('one', 'Bash'),
    {
      type: 'user',
      tool_use_result: { backgroundTaskId: 'shell' },
      message: { content: [{ type: 'tool_result', tool_use_id: 'one' }] },
    },
  ]
  expect(index.update(events, {})).toEqual([])
  const tasks = { shell: { task_type: 'local_bash', task_id: 'shell' } }
  expect(index.update(events, tasks)).toMatchObject([
    { id: 'shell', toolUseId: 'one', state: 'running', title: 'Check project', background: true },
  ])
})

it.each([
  ['error', 'failed'],
  ['failed', 'failed'],
  ['killed', 'stopped'],
  ['cancelled', 'stopped'],
  ['paused', 'paused'],
  ['completed', 'completed'],
  ['unavailable', 'history'],
])('uses the same %s outcome for live shell tasks and saved monitor notices', (status, state) => {
  const job = { ...start, subtype: 'task_notification', status }
  expect(new JobIndex().update([tool('one', 'Bash')], { job1: job })[0].state).toBe(state)
  const text =
    '<task-notification><task-id>job1</task-id><tool-use-id>one</tool-use-id>' +
    '<status> ' +
    status +
    ' </status></task-notification>'
  const events = [
    tool('one', 'Monitor'),
    { type: 'user', message: { content: [{ type: 'text', text }] } },
  ]
  expect(new JobIndex().update(events, {})).toMatchObject([{ state, live: false }])
})

it('keeps failed monitor receipts distinct from cancelled calls and launch-only receipts', () => {
  const receipt = (status: string, is_error: boolean) => ({
    type: 'tool_result',
    tool_use_id: 'one',
    toolUseResult: { taskId: 'job1', status },
    is_error,
  })
  const view = (block: object) =>
    new JobIndex().update(
      [tool('one', 'Monitor'), { type: 'user', message: { content: [block] } }],
      {},
    )[0]
  expect(view(receipt('async_launched', false)).state).toBe('history')
  expect(view(receipt('error', false)).state).toBe('failed')
  expect(view(receipt('completed', true)).state).toBe('failed')
  expect(view(receipt('cancelled', true)).state).toBe('stopped')
})

it('uses archive notifications and ignores status tags embedded in monitor output', () => {
  const index = new JobIndex()
  const events: object[] = [
    tool('one', 'Monitor'),
    { ...start, type: 'system' },
    {
      type: 'user',
      message: {
        content:
          '<task-notification><task-id>job1</task-id><event><status>completed</status></event></task-notification>',
      },
    },
  ]
  expect(index.update(events, {})).toMatchObject([
    { live: false, state: 'history', output: '<status>completed</status>' },
  ])
  events.push({ type: 'system', subtype: 'task_notification', task_id: 'job1', error: 'failed' })
  expect(index.update(events, {})[0].state).toBe('failed')
})

it('resolves a detached shell from a start record and a later background receipt', () => {
  const index = new JobIndex()
  const first = { type: 'system', ...start, is_backgrounded: false }
  const events = [tool('one', 'Bash'), first]
  const snapshot = { job1: { task_id: 'job1', task_type: 'local_bash' } }
  expect(index.update(events, snapshot)).toMatchObject([{ toolUseId: 'one', title: 'Check project' }])
  const result = {
    type: 'user',
    toolUseResult: { backgroundTaskId: 'job1' },
    message: { content: [{ type: 'tool_result', tool_use_id: 'one' }] },
  }
  expect(index.update([...events, result], { job1: first })[0].background).toBe(true)
  const restarted = { ...first, tool_use_id: 'two', run_id: 'restart' }
  expect(index.update([...events, result, tool('two', 'Bash')], { job1: restarted })[0].background).toBe(
    false,
  )
})
