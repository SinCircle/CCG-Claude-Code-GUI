import { afterEach, expect, it, vi } from 'vitest'
import {
  agentAnswer,
  agentReceipt,
  agentRows,
  agentSections,
  runningAgents,
  updateTasks,
} from './agents'
import { Feed, toolRunning } from './fold/feed'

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

it('retains partial task metrics after the live CLI is disconnected', () => {
  const events = [
    agent('call'),
    started,
    { type: 'system', subtype: 'task_progress', task_id: 'task', usage: { total_tokens: 812 } },
    { type: 'system', subtype: 'task_updated', task_id: 'task', patch: { usage: { tool_uses: 2 } } },
    {
      type: 'system',
      subtype: 'task_notification',
      task_id: 'task',
      status: 'completed',
      duration_ms: 3500,
    },
  ]
  const [row] = agentRows(events, {}, [], false)
  expect(row.usage).toEqual({ total_tokens: 812, tool_uses: 2, duration_ms: 3500 })
  expect(row.status).toBe('completed')
  expect(row.started).toBeUndefined()
})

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
  tasks = updateTasks(tasks, { ...progress, duration_ms: 1900 })
  expect(agentRows([], tasks, [], true)[0].usage?.duration_ms).toBe(1900)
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

it('keeps live rows in launch order across log polls and sorts only history by recency', () => {
  const events = [agent('a'), agent('b'), agent('c')]
  const tasks = Object.fromEntries(
    ['a', 'b', 'c'].map((id, i) => [
      id,
      { ...started, tool_use_id: id, task_id: id, started: 10 + i, status: 'running' },
    ]),
  )
  const poll = (ids: string[]) => {
    const files = ids.map((id, i) => ({ id, toolUseId: id, modified: 100 - i, bytes: 20 }))
    const { live, history } = agentSections(agentRows(events, tasks, files, true))
    return [live.map((row) => row.key), history.map((row) => row.key)]
  }
  const order = ['a', 'b', 'c']
  expect(poll([])).toEqual([order, []])
  expect(poll(['c', 'y', 'a', 'b', 'x'])).toEqual([order, ['y', 'x']])
  expect(poll(['b', 'x', 'c', 'y', 'a'])).toEqual([order, ['x', 'y']])
  tasks.b.status = 'completed'
  expect(poll(['x', 'c', 'b', 'a', 'y'])).toEqual([
    ['a', 'c'],
    ['x', 'b', 'y'],
  ])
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

it.each([
  ['failed', 'failed'],
  ['error', 'failed'],
  ['killed', 'stopped'],
  ['canceled', 'stopped'],
  ['cancelled', 'stopped'],
  ['completed', 'completed'],
])('freezes %s in patches and snapshots until a new run starts', (status, expected) => {
  const snapshot = (entry: object) => ({ subtype: 'background_tasks_changed', tasks: [entry] })
  const initial = updateTasks({}, started)
  const patch = { subtype: 'task_updated', task_id: 'task', patch: { status } }
  for (const event of [patch, snapshot({ ...started, status })]) {
    const tasks = updateTasks(initial, event)
    expect(tasks.task).toMatchObject({ subtype: 'task_notification', status: expected })
    expect(runningAgents(tasks)).toBe(0)
    const late = updateTasks(tasks, snapshot({ ...started, status: 'running' }))
    expect(agentRows([], late, [], true)[0].status).toBe(expected)
    const next = updateTasks(late, snapshot({ ...started, run_id: 'v2' }))
    expect(runningAgents(next)).toBe(1)
  }
})

it('distinguishes resumable pauses from final notices with no known outcome', () => {
  const notification = { subtype: 'task_notification', task_id: 'task' }
  const paused = updateTasks(updateTasks({}, started), { ...notification, status: 'paused' })
  expect(agentRows([], paused, [], false)[0].status).toBe('paused')
  const resumed = updateTasks(paused, { subtype: 'task_updated', task_id: 'task', status: 'running' })
  expect(runningAgents(resumed)).toBe(1)
  const unknown = updateTasks(resumed, { ...notification, status: 'unavailable' })
  expect(runningAgents(unknown)).toBe(0)
  expect(agentRows([], unknown, [], false)[0].status).toBe('history')
})

it('preserves explicit result failures, interruptions and file metadata over a generic finished flag', () => {
  const file = { id: 'abc', modified: 1, bytes: 0, status: 'completed' }
  const result = (content?: string, toolUseResult?: object) => ({
    type: 'user',
    agentId: 'abc',
    toolUseResult,
    message: { content: [{ type: 'tool_result', tool_use_id: 'call', is_error: true, content }] },
  })
  const view = (event: object) => agentRows([agent('call'), event], {}, [file], true)[0]
  expect(view(result())).toMatchObject({ status: 'failed', error: true })
  expect(view(result('Could not stop the test')).status).toBe('failed')
  expect(view(result('[Request interrupted by user for tool use]')).status).toBe('stopped')
  expect(view(result('An error occurred', { status: 'cancelled' })).status).toBe('stopped')
  for (const [status, expected] of [
    ['error', 'failed'],
    ['killed', 'stopped'],
    ['paused', 'paused'],
  ]) {
    expect(agentRows([], {}, [{ ...file, status }], false)[0].status).toBe(expected)
  }
  expect(agentRows([], {}, [file], false)[0].status).toBe('completed')
})

it('resolves saved agent outcomes by task or invocation without making a live task', () => {
  const receipt = (status: string) => ({
    type: 'user',
    tool_use_result: { status, agentId: 'abc', taskId: 't' },
    message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'Message' }] },
  })
  const view = (...events: object[]) => agentRows([agent('call'), ...events], {}, [], false)[0]
  expect(view(receipt('unknown')).status).toBe('history')
  expect(view(receipt('error')).status).toBe('failed')
  expect(view(receipt('async_launched')).status).toBe('history')
  const failed = { ...started, subtype: 'task_notification', status: 'failed' }
  expect(view(failed, receipt('async_launched')).status).toBe('failed')
  for (const key of ['<task-id>t</task-id>', '<tool-use-id>call</tool-use-id>']) {
    const text = '<task-notification>' + key + '<status>failed</status></task-notification>'
    const row = view(receipt('async_launched'), { type: 'user', message: { content: text } })
    expect(row.status).toBe('failed')
    expect(row.taskId).toBeUndefined()
  }
})

it.each(['running', 'paused'])('keeps a removed %s task inactive through delayed progress', (status) => {
  const snapshot = (tasks: object[]) => ({ subtype: 'background_tasks_changed', tasks })
  const initial = updateTasks({}, snapshot([{ ...started, status }]))
  const removed = updateTasks(initial, snapshot([]))
  expect(removed.task).toMatchObject({ subtype: 'task_notification', inSnapshot: false })
  const late = updateTasks(removed, { subtype: 'task_progress', task_id: 'task', status: 'running' })
  expect(runningAgents(late)).toBe(0)
  expect(late.task.subtype).toBe('task_notification')
  const finished = updateTasks(late, {
    subtype: 'task_updated',
    task_id: 'task',
    patch: { status: 'completed' },
  })
  expect(finished.task.status).toBe('completed')
  expect(runningAgents(updateTasks(finished, started))).toBe(0)
  expect(runningAgents(updateTasks(finished, { ...started, run_id: 'v2' }))).toBe(1)
  expect(runningAgents(updateTasks(removed, snapshot([started])))).toBe(1)
})

it('joins task snapshots to launches by file ID before building the parent tree', () => {
  const events = [agent('a'), { ...agent('b'), parent_tool_use_id: 'a' }]
  const tasks = { task: { ...started, tool_use_id: undefined } }
  const files = [{ id: 'task', toolUseId: 'a', modified: 1, bytes: 12 }]
  expect(agentRows(events, tasks, files, true)).toMatchObject([
    { key: 'a', id: 'task', taskId: 'task', status: 'running' },
    { key: 'b', parent: 'a', status: 'running' },
  ])
})

it('retains the parent of a streamed call when the final envelope omits it', () => {
  const child = agent('b')
  const events = [
    agent('call'),
    {
      type: 'stream_event',
      parent_tool_use_id: 'call',
      event: { type: 'content_block_start', content_block: child.message.content[0] },
    },
    child,
  ]
  expect(agentRows(events, { task: started }, [], false)).toMatchObject([
    { key: 'call', status: 'running' },
    { key: 'b', parent: 'call', status: 'running' },
  ])
})

it('routes an approval without a parent ID only to the agent that owns the tool', () => {
  const events = [
    agent('call'),
    agent('other'),
    {
      type: 'assistant',
      parent_tool_use_id: 'call',
      ccgReceivedAt: 1000,
      message: { content: [{ type: 'tool_use', id: 'read', name: 'Read' }] },
    },
    { type: 'ccg_tool_decision', tool_use_id: 'read', allow: true, ccgReceivedAt: 32000 },
  ]
  const rows = agentRows(events, { task: started }, [], true)
  expect(rows.find((r) => r.key === 'other')?.events).toHaveLength(0)
  expect(new Feed(true).update(rows.find((r) => r.key === 'call')!.events)).toMatchObject([
    { actions: [{ name: 'Read', toolStarted: 32000 }] },
  ])
  expect(new Feed().update(events)).toMatchObject([{ actions: [{ name: 'Agent' }, { name: 'Agent' }] }])
})

it('routes a batch without a parent ID to each child timeline by tool ID', () => {
  const read = (parent: string, ...ids: string[]) => ({
    type: 'assistant',
    parent_tool_use_id: parent,
    message: { content: ids.map((id) => ({ type: 'tool_use', name: 'Read', id })) },
  })
  const result = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: id })
  const events = [
    agent('call'),
    agent('other'),
    read('call', 'a', 'b'),
    read('other', 'c'),
    {
      type: 'user',
      uuid: 'batch',
      message: { content: [result('a'), result('c'), result('b'), { type: 'text', text: 'Main' }] },
    },
  ]
  const rows = agentRows(events, { task: started }, [], true)
  for (const row of rows) {
    const ids = row.key === 'call' ? ['a', 'b'] : ['c']
    expect(toolRunning(row.action)).toBe(false)
    expect(new Feed(true).update(row.events)).toMatchObject([
      { actions: ids.map((id) => ({ toolUseId: id, done: true, output: id })) },
    ])
  }
  expect(new Feed().update(events)).toMatchObject([
    { actions: [{ name: 'Agent' }, { name: 'Agent' }] },
    { kind: 'user', text: 'Main' },
  ])
})

it('does not let an orphan tool heartbeat mask the saved transcript', () => {
  const events = [
    agent('call'),
    { type: 'tool_progress', parent_tool_use_id: 'call', tool_use_id: 'read' },
  ]
  expect(agentRows(events, { task: started }, [], false)[0].events).toHaveLength(0)
})

it('stops an embedded tool on a task-only receipt without waking the main conversation', () => {
  const events = [
    agent('call'),
    {
      type: 'assistant',
      parent_tool_use_id: 'call',
      ccgReceivedAt: 1000,
      message: { content: [{ type: 'tool_use', id: 'shell', name: 'Bash' }] },
    },
    {
      type: 'system',
      subtype: 'task_notification',
      tool_use_id: 'shell',
      task_id: 'build',
      ccgReceivedAt: 17000,
    },
  ]
  const [child] = agentRows(events, { task: started }, [], true)
  expect(toolRunning(child.action)).toBe(false)
  const feed = new Feed(true)
  expect(feed.display(child.events, true)).toMatchObject([{ actions: [{ name: 'Bash', done: true }] }])
  expect(feed.agentProgress?.timing(26999).phase).toBe('')
  expect(feed.agentProgress?.timing(27000).phase).toBe('waiting')
  expect(new Feed().update(events)).toMatchObject([{ actions: [{ name: 'Agent' }] }])
})

it('animates only the pending child call as parallel tools return and late events arrive', () => {
  const child = (type: string, ...content: object[]) => ({
    type,
    parent_tool_use_id: 'call',
    message: { content },
  })
  const read = { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'notes.md' } }
  const lookup = { type: 'mcp_tool_use', id: 'lookup', name: 'mcp__docs__search', input: {} }
  const events: object[] = [agent('call'), child('assistant', read, lookup)]
  const active = () => agentRows(events, { task: started }, [], true)[0]
  expect(active().action?.toolUseId).toBe('lookup')
  expect(toolRunning(active().action)).toBe(true)
  events.push(child('assistant', { type: 'mcp_tool_result', tool_use_id: 'lookup' }))
  expect(active().action?.toolUseId).toBe('read')
  expect(toolRunning(active().action)).toBe(true)
  events.push(child('user', { type: 'tool_result', tool_use_id: 'read', is_error: true }))
  events.push(child('assistant', lookup), {
    type: 'tool_progress',
    parent_tool_use_id: 'call',
    tool_use_id: 'read',
    description: 'Late progress',
  })
  expect(active()).toMatchObject({
    status: 'running',
    toolCount: 2,
    action: { toolUseId: 'read', done: true, error: true },
  })
  expect(toolRunning(active().action)).toBe(false)
  events.push(child('assistant', { ...read, id: 'retry' }))
  expect(toolRunning(active().action)).toBe(true)
  events.push({ type: 'ccg_tool_decision', tool_use_id: 'retry', allow: false })
  expect(toolRunning(active().action)).toBe(false)
})
