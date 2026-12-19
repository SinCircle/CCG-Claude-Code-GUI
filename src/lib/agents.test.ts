import { expect, it } from 'vitest'
import { agentAnswer, agentReceipt, agentRows, runningAgents, updateTasks } from './agents'
import { Feed } from './fold/feed'

const agent = (id: string) => ({
  type: 'assistant',
  message: {
    content: [
      {
        type: 'tool_use',
        id,
        name: 'Agent',
        input: { description: 'Check tests', prompt: 'Look at the report', subagent_type: 'Explore' },
      },
    ],
  },
})
const started = {
  type: 'system',
  subtype: 'task_started',
  task_type: 'local_agent',
  tool_use_id: 'call',
  task_id: 'task',
  run_id: 'v1',
}

it('separates internal background receipts from actual results', () => {
  const receipt = [
    { type: 'text', text: 'Async agent launched successfully.\nagentId: abc123\nInternal routing' },
  ]
  expect(agentReceipt(receipt)).toBe(true)
  expect(agentReceipt('A useful answer')).toBe(false)
  expect(agentAnswer('A useful answer\nagentId: abc123 (internal)\n<usage>test</usage>')).toBe(
    'A useful answer',
  )
})

it('combines live progress and a saved subagent by ID, keeping unrelated agents separate', () => {
  const tasks = updateTasks(updateTasks({}, started), {
    subtype: 'task_progress',
    task_id: 'task',
    last_tool_name: 'Grep',
    usage: { total_tokens: 912, tool_uses: 2 },
    summary: 'Reading output',
  })
  const read = { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'a.txt' } }
  const events = [
    agent('call'),
    agent('parallel'),
    {
      type: 'stream_event',
      parent_tool_use_id: 'call',
      event: { type: 'content_block_start', content_block: read, index: 0 },
    },
    { type: 'assistant', parent_tool_use_id: 'call', message: { content: [read] } },
    {
      type: 'user',
      parent_tool_use_id: 'call',
      message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: 'ok' }] },
    },
    {
      type: 'assistant',
      parent_tool_use_id: 'call',
      message: { content: [{ type: 'text', text: 'Tests look good.' }] },
    },
  ]
  const rows = agentRows(
    events,
    tasks,
    [{ id: 'subagent', toolUseId: 'call', modified: 10, bytes: 42 }],
    true,
  )
  expect(rows).toHaveLength(2)
  const row = rows.find((row) => row.key === 'call')!
  expect(row).toMatchObject({
    id: 'subagent',
    taskId: 'task',
    status: 'running',
    type: 'Explore',
    toolCount: 1,
    usage: { total_tokens: 912, tool_uses: 2 },
    progress: 'Reading output',
  })
  expect(new Feed(true).update(row.events)).toMatchObject([
    { kind: 'group', actions: [{ name: 'Read', done: true, output: 'ok' }] },
    { kind: 'assistant', text: 'Tests look good.' },
  ])
  expect(runningAgents(tasks)).toBe(1)
})

it('matches agentId in historical result text without exposing a stop action', () => {
  const rows = agentRows(
    [
      agent('call'),
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call',
              content: 'Found results\nagentId: abc123 (for resuming...)',
            },
          ],
        },
      },
    ],
    {},
    [{ id: 'abc123', modified: 123, bytes: 10, model: 'sonnet' }],
    false,
  )
  expect(rows).toMatchObject([{ key: 'call', id: 'abc123', model: 'sonnet', status: 'completed' }])
  expect(rows[0].taskId).toBeUndefined()
})

it('does not treat shell tasks as agents or apply stale updates after a task restarts', () => {
  const tasks = updateTasks(updateTasks({}, started), {
    ...started,
    task_id: 'bash',
    tool_use_id: 'bash-call',
    task_type: 'local_bash',
  })
  const paused = updateTasks(tasks, {
    subtype: 'task_updated',
    task_id: 'task',
    patch: { status: 'paused' },
  })
  expect(runningAgents(paused)).toBe(0)
  expect(agentRows([], paused, [], false)).toMatchObject([{ key: 'call', status: 'paused' }])
  const resumed = updateTasks(paused, { ...started, run_id: 'v2' })
  const late = updateTasks(resumed, {
    subtype: 'task_notification',
    task_id: 'task',
    run_id: 'v1',
    status: 'completed',
  })
  expect(late).toBe(resumed)
  expect(runningAgents(late)).toBe(1)
  const stopped = updateTasks(late, {
    subtype: 'task_notification',
    task_id: 'task',
    run_id: 'v2',
    status: 'stopped',
  })
  expect(runningAgents(stopped)).toBe(0)
  expect(agentRows([], stopped, [], false)).toMatchObject([{ key: 'call', status: 'stopped' }])
})

it('tracks background membership while retaining foreground tasks', () => {
  const foreground = updateTasks({}, started)
  const added = updateTasks(foreground, {
    subtype: 'background_tasks_changed',
    tasks: [{ task_type: 'local_agent', task_id: 'other' }],
  })
  expect(runningAgents(added)).toBe(2)
  const removed = updateTasks(added, { subtype: 'background_tasks_changed', tasks: [] })
  expect(runningAgents(removed)).toBe(1)
  expect(removed.other.subtype).toBe('task_notification')
})
