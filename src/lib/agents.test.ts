import { afterEach, expect, it, vi } from 'vitest'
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

afterEach(() => vi.restoreAllMocks())

it('preserves incremental counters and excludes paused time without counting repeated snapshots twice', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000)
  const progress = { subtype: 'task_progress', task_id: 'task' }
  const update = { subtype: 'task_updated', task_id: 'task' }
  const initial = updateTasks({}, { ...started, usage: { total_tokens: 812, tool_uses: 2 } })
  clock.mockReturnValue(12_000)
  let tasks = updateTasks(initial, { ...progress, usage: { total_tokens: 912 } })
  tasks = updateTasks(tasks, {
    ...update,
    usage: { tool_uses: 3 },
    patch: { usage: { duration_ms: 1800 } },
  })
  expect(tasks.task.usage).toEqual({ total_tokens: 912, tool_uses: 3, duration_ms: 1800 })
  expect(initial.task.usage).toEqual({ total_tokens: 812, tool_uses: 2 })
  tasks = updateTasks(tasks, { ...update, patch: { status: 'paused' } })
  expect(tasks.task.usage.duration_ms).toBe(2000)
  clock.mockReturnValue(19_000)
  tasks = updateTasks(tasks, { ...progress, usage: { total_tokens: 912 } })
  expect(tasks.task.usage.duration_ms).toBe(2000)
  tasks = updateTasks(tasks, { ...update, patch: { status: 'running' } })
  expect(tasks.task.started).toBe(17_000)
  clock.mockReturnValue(20_000)
  tasks = updateTasks(tasks, { ...update, patch: { status: 'completed' } })
  expect(tasks.task.usage.duration_ms).toBe(3000)
  clock.mockReturnValue(25_000)
  tasks = updateTasks(tasks, { subtype: 'task_notification', task_id: 'task', status: 'completed' })
  expect(tasks.task.usage).toEqual({ total_tokens: 912, tool_uses: 3, duration_ms: 3000 })
  const restart = updateTasks(tasks, { ...started, run_id: 'v2' })
  expect(restart.task.started).toBe(25_000)
  expect(restart.task.usage).toBeUndefined()
})

it('anchors snapshots to reported elapsed time or first observation and freezes disappearing jobs', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(50_000)
  const snapshot = (tasks: unknown[]) => ({ subtype: 'background_tasks_changed', tasks })
  const a = { task_id: 'a', run_id: '1', task_type: 'local_bash' }
  const b = { task_id: 'b', task_type: 'local_agent' }
  let tasks = updateTasks({}, snapshot([{ ...a, duration_ms: 8500 }, b]))
  expect(tasks.a.started).toBe(41_500)
  expect(tasks.b.started).toBe(50_000)
  clock.mockReturnValue(52_000)
  tasks = updateTasks(tasks, snapshot([a, b]))
  expect(tasks.a.started).toBe(41_500)
  expect(tasks.b.started).toBe(50_000)
  tasks = updateTasks(tasks, snapshot([{ ...a, run_id: '2' }]))
  expect(tasks.a.started).toBe(52_000)
  expect(tasks.a.duration_ms).toBeUndefined()
  expect(tasks.b.duration_ms).toBe(2000)
})

it('prefers agent invocation names and combines explicit usage with the saved result footer', () => {
  const name = { ...started, agent_name: 'Reader', name: 'Agent' }
  const tasks = updateTasks({}, name)
  expect(agentRows([], tasks, [], true)[0].name).toBe('Reader')
  const call = agent('call')
  Object.assign(call.message.content[0].input, { name: 'Reviewer' })
  expect(agentRows([call], tasks, [], true)[0].name).toBe('Reviewer')
  const result = {
    type: 'tool_result',
    tool_use_id: 'call',
    content: [
      {
        type: 'text',
        text: 'OK\nagentId: ab12\n<usage>total_tokens: 604\ntool_uses: 4\nduration_ms: 7060</usage>',
      },
    ],
  }
  const saved = { type: 'user', message: { content: [result] } }
  expect(agentRows([call, saved], {}, [], false)[0].usage).toEqual({
    total_tokens: 604,
    tool_uses: 4,
    duration_ms: 7060,
  })
  const receipt = { ...saved, tool_use_result: { totalTokens: 655, totalDurationMs: 7082 } }
  expect(agentRows([call, receipt], {}, [], false)[0].usage).toEqual({
    total_tokens: 655,
    tool_uses: 4,
    duration_ms: 7082,
  })
})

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
