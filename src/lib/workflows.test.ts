import { expect, it } from 'vitest'
import { WorkflowIndex, phaseInfo, workerLabel, workerActionKey } from './workflows'
import { workflowAgent, agentRows, runningAgents, runningWorkflows, updateTasks } from './agents'
import { JobIndex } from './jobs'
import { Feed } from './fold/feed'

const use = {
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id: 'call', name: 'Workflow', input: { name: 'check' } }] },
}
const start = {
  type: 'system',
  subtype: 'task_started',
  task_id: 'task',
  task_type: 'local_workflow',
  workflow_name: 'check',
  description: 'Review',
  run_id: 'live-run',
  tool_use_id: 'call',
}
const receipt = {
  type: 'user',
  tool_use_result: {
    status: 'async_launched',
    taskId: 'task',
    taskType: 'local_workflow',
    runId: 'wf_123456',
    workflowName: 'check',
    summary: 'Review',
  },
  message: {
    content: [
      {
        type: 'tool_result',
        tool_use_id: 'call',
        content: 'Workflow launched in background. Task ID: task',
      },
    ],
  },
}
const phase = { type: 'workflow_phase', index: 1, title: 'Inspect' }
const agent = { type: 'workflow_agent', index: 1, phaseIndex: 1, label: 'Check A', state: 'start' }
const done = { ...agent, agentId: 'abc', state: 'done', tokens: 42 }
const progress = {
  type: 'system',
  subtype: 'task_progress',
  task_id: 'task',
  run_id: 'live-run',
  workflow_progress: [phase, agent],
}
const finish = {
  type: 'system',
  subtype: 'task_notification',
  task_id: 'task',
  status: 'completed',
  run_id: 'live-run',
}
const historyNotice = {
  type: 'user',
  message: {
    content:
      '<task-notification><task-id>task</task-id><tool-use-id>call</tool-use-id><status>completed</status><summary>Done</summary><result>Ready</result></task-notification>',
  },
}

it('trims only the current phase prefix and preserves filenames and nested labels', () => {
  expect(workerLabel('Inspect', 'Inspect: code: style')).toBe('code: style')
  expect(workerLabel('核验', '核验： 接口')).toBe('接口')
  expect(workerLabel('核验', '调研:接口')).toBe('调研:接口')
  expect(workerLabel('Inspect', 'C:\\work')).toBe('C:\\work')
  expect(workerLabel('Inspect', 'Inspect:  ')).toBe('Inspect:  ')
})

it('keeps the active phase open through gaps, folds past phases, and exposes pauses and stops', () => {
  const snapshot = (steps: unknown[]) => {
    const event = { ...progress, workflow_progress: steps }
    return new WorkflowIndex().update(
      [use, start, receipt, event],
      updateTasks(updateTasks({}, start), event),
    )[0]
  }
  const gap = snapshot([phase, done])
  expect(phaseInfo(gap, gap.phases[0])).toMatchObject({
    done: 1,
    total: 1,
    current: true,
    working: false,
    defaultOpen: true,
  })
  const next = snapshot([phase, done, { ...phase, index: 2, title: 'Report' }])
  expect(phaseInfo(next, next.phases[0]).defaultOpen).toBe(false)
  expect(phaseInfo(next, next.phases[1])).toMatchObject({ current: true, total: 0, defaultOpen: false })
  const later = snapshot([phase, done, { ...agent, index: 2, phaseIndex: 2, state: 'queued' }])
  expect(phaseInfo(later, later.phases[1])).toMatchObject({
    current: true,
    working: true,
    defaultOpen: true,
  })
  for (const state of ['paused', 'stopped'] as const) {
    const run = snapshot([phase, { ...agent, state }])
    expect(phaseInfo({ ...run, state }, run.phases[0])).toMatchObject({
      current: false,
      defaultOpen: true,
    })
  }
})

it('distinguishes stopped workers from a running phase and preserves reported worker metrics', () => {
  const startedAt = 1735689600000
  const event = {
    ...progress,
    workflow_progress: [
      phase,
      { ...agent, startedAt, tokens: 0 },
      { ...agent, index: 2, state: 'stopped' },
      { ...done, index: 3, cached: true },
      { ...done, index: 4, skipped: true },
    ],
  }
  const run = new WorkflowIndex().update(
    [use, start, receipt, event],
    updateTasks(updateTasks({}, start), event),
  )[0]
  const first = run.phases[0]
  expect(first.workers[0]).toMatchObject({ started: startedAt, tokens: 0 })
  expect(first.workers.map((w) => w.state)).toEqual(['running', 'stopped', 'cached', 'skipped'])
  expect(phaseInfo(run, first)).toMatchObject({
    current: true,
    working: true,
    stoppedCount: 1,
    done: 1,
    total: 4,
  })
})

it('looks up descriptions by live call identity while keeping command snippets out of fallback labels', () => {
  const step = {
    ...agent,
    agentId: 'abc',
    lastToolName: 'Bash',
    lastToolSummary: 'git status',
    toolCalls: 2,
  }
  const event = { ...progress, workflow_progress: [phase, step] }
  const run = new WorkflowIndex().update(
    [use, start, receipt, event],
    updateTasks(updateTasks({}, start), event),
  )[0]
  const worker = run.phases[0].workers[0]
  const key = workerActionKey('s', run, worker)
  expect(key).toBeTruthy()
  expect(workerActionKey('s', run, { ...worker, tokens: 123, duration: 8000 })).toBe(key)
  expect(workerActionKey('s', run, { ...worker, toolCalls: 3 })).not.toBe(key)
  expect(workerActionKey('s', run, { ...worker, lookupSummary: 'git diff' })).not.toBe(key)
  expect(workerActionKey('other', run, worker)).not.toBe(key)
  expect(workerActionKey('s', { ...run, runId: 'another' }, worker)).not.toBe(key)
  expect(workerActionKey('s', { ...run, state: 'history' }, worker)).toBe('')
  expect(workerActionKey('s', run, { ...worker, state: 'completed' })).toBe('')
  expect(workerActionKey('s', run, { ...worker, lookupSummary: '' })).toBe('')
})

it('counts workflows once and replaces the phase snapshot when the real worker ID arrives', () => {
  const index = new WorkflowIndex()
  const events = [use, start, receipt, progress]
  let tasks = updateTasks(updateTasks({}, start), progress)
  expect(runningAgents(tasks)).toBe(0)
  expect(runningWorkflows(tasks)).toBe(1)
  expect(new JobIndex().update(events, tasks)).toEqual([])
  const rows = index.update(events, tasks)
  expect(rows).toMatchObject([
    {
      key: 'call',
      state: 'running',
      title: 'Review',
      runId: 'wf_123456',
      phases: [{ title: 'Inspect', workers: [{ id: '', state: 'running' }] }],
    },
  ])
  expect(index.update([...events, { type: 'stream_event' }], tasks)).toBe(rows)
  const completed = { ...progress, workflow_progress: [phase, done], usage: { total_tokens: 42 } }
  tasks = updateTasks(tasks, completed)
  const next = index.update([...events, completed], tasks)
  expect(next).toMatchObject([
    { state: 'running', tokens: 42, phases: [{ workers: [{ id: 'abc', state: 'completed' }] }] },
  ])
  expect(runningWorkflows(updateTasks(tasks, { ...start, task_id: 'another' }))).toBe(2)
  tasks = updateTasks(tasks, finish)
  expect(runningWorkflows(tasks)).toBe(0)
  expect(index.update([...events, completed, finish], tasks)[0].state).toBe('completed')
  expect(index.update([...events, completed, finish], {})[0].state).toBe('completed')
})

it('keeps elapsed time and counters across partial workflow updates and reconnects', () => {
  const events = [
    use,
    start,
    receipt,
    { ...progress, usage: { total_tokens: 842, tool_uses: 4 } },
    { ...finish, duration_ms: 9820, usage: { tool_uses: 6 } },
  ]
  const index = new WorkflowIndex()
  const [partial] = index.update(events, { task: { ...start, usage: { duration_ms: 9930 } } })
  expect(partial).toMatchObject({ tokens: 842, tools: 6, duration: 9930 })
  const [saved] = index.update(events, {})
  expect(saved).toMatchObject({ state: 'completed', tokens: 842, tools: 6, duration: 9820 })
})

it('keeps a launch receipt read-only after restore and associates the later notification with its original call', () => {
  const index = new WorkflowIndex()
  expect(index.update([use, receipt], {})).toMatchObject([{ state: 'history', taskId: undefined }])
  const events = [use, receipt, historyNotice]
  expect(index.update(events, {})).toMatchObject([{ state: 'completed', taskId: undefined }])
  expect(new Feed().update(events)).toMatchObject([
    { kind: 'group', actions: [{ name: 'Workflow', progress: 'Done' }] },
  ])
  expect(index.update([], {})).toEqual([])
})

it('uses only live task identities for stopping, including a workflow restored by a background snapshot', () => {
  const snapshot = updateTasks(
    {},
    {
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'task', task_type: 'local_workflow', description: 'Review' }],
    },
  )
  const index = new WorkflowIndex()
  expect(index.update([use, receipt], snapshot)).toMatchObject([
    { state: 'running', key: 'call', taskId: 'task' },
  ])
  const missing = updateTasks(snapshot, { subtype: 'background_tasks_changed', tasks: [] })
  expect(index.update([use, receipt], missing)[0].state).toBe('history')
  expect(runningWorkflows(missing)).toBe(0)
  const restored = updateTasks(missing, { subtype: 'background_tasks_changed', tasks: [start] })
  expect(runningWorkflows(restored)).toBe(1)
  expect(index.update([use, receipt, finish], missing)[0].state).toBe('completed')
  const failed = updateTasks(missing, { ...finish, status: 'error' })
  expect(index.update([use, receipt], failed)[0].state).toBe('failed')
})

it('joins archived phases to the right agent file even if a resumed run reuses an ID', () => {
  const archive = {
    ...receipt,
    tool_use_result: {
      ...receipt.tool_use_result,
      status: 'completed',
      totalTokens: 42,
      durationMs: 1720,
      workflowProgress: [phase, done],
    },
  }
  const runs = new WorkflowIndex().update([use, archive], {})
  expect(runs).toMatchObject([
    { state: 'completed', tokens: 42, duration: 1720, agents: 1, taskId: undefined },
  ])
  const files = ['wf_123456', 'wf_654321'].map((workflowRunId) => ({
    workflowRunId,
    id: 'abc',
    bytes: 1,
    modified: 100,
  }))
  const global = { id: 'abc', bytes: 0, modified: 200 }
  const agents = agentRows([use, archive], {}, [...files, global], false)
  expect(agents).toMatchObject([{ file: global }])
  expect(agentRows([use, archive], {}, files, false)).toEqual([])
  expect(workflowAgent(runs[0], 'abc', [files[1], global])?.file).toBeUndefined()
  expect(workflowAgent(runs[0], 'abc', [...files, global])).toMatchObject({
    title: 'Check A',
    file: files[0],
  })
})

it('keeps individual outcomes and details through a pause and a stop of the parent', () => {
  const workers = ['progress', 'error', 'killed', 'done', 'queued', 'skipped', 'cached'].map(
    (state, index) => ({ ...agent, index, state, agentId: 'a' + index }),
  )
  const event = { ...progress, workflow_progress: [phase, ...workers] }
  const initial = updateTasks(updateTasks({}, start), event)
  const view = (status: string) => {
    const tasks = updateTasks(initial, { subtype: 'task_updated', task_id: 'task', patch: { status } })
    const run = new WorkflowIndex().update([use, receipt, event], tasks)[0]
    const step = run.phases[0]
    const states = step.workers.map((worker) => worker.state)
    expect(workers.map((w) => workflowAgent(run, w.agentId, [])?.status)).toEqual(states)
    return { states, info: phaseInfo(run, step) }
  }
  const active = view('running')
  expect(active.states).toEqual([
    'running',
    'failed',
    'stopped',
    'completed',
    'queued',
    'skipped',
    'cached',
  ])
  expect(active.info).toMatchObject({ state: 'running', failedCount: 1, stoppedCount: 1, done: 2 })
  expect(view('paused').info).toMatchObject({ state: 'paused', pausedCount: 1, working: false })
  const stopped = view('stopped')
  expect(stopped.states).toEqual([
    'stopped',
    'failed',
    'stopped',
    'completed',
    'stopped',
    'skipped',
    'cached',
  ])
  expect(stopped.info).toMatchObject({
    state: 'failed',
    failedCount: 1,
    stoppedCount: 3,
    defaultOpen: true,
  })
})

it('does not infer worker or phase success from a completed or failed archive', () => {
  const restore = (status: string, state: string) => {
    const archive = {
      ...receipt,
      tool_use_result: {
        ...receipt.tool_use_result,
        status,
        phases: ['Inspect', 'Report'],
        workflowProgress: [phase, { ...done, state }],
      },
    }
    const run = new WorkflowIndex().update([use, archive], {})[0]
    return [run.state, ...run.phases.map((p) => phaseInfo(run, p).state)]
  }
  expect(restore('completed', 'progress')).toEqual(['completed', 'history', 'queued'])
  expect(restore('error', 'failed')).toEqual(['failed', 'failed', 'queued'])
  expect(restore('failed', 'done')).toEqual(['failed', 'completed', 'queued'])
  expect(restore('cancelled', 'stopped')).toEqual(['stopped', 'stopped', 'queued'])
  expect(restore('unknown', 'unknown')).toEqual(['history', 'history', 'queued'])
})

it('recognizes failed workflow notices, failed launches and explicit interruptions', () => {
  const view = (...events: object[]) => new WorkflowIndex().update([use, ...events], {})[0].state
  const failure = (content: string) => ({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'call', content, is_error: true }] },
  })
  expect(view(failure('Invalid workflow'))).toBe('failed')
  expect(view(failure('[Request interrupted by user]'))).toBe('stopped')
  expect(view(start, receipt, { ...finish, status: 'error' })).toBe('failed')
  const content = historyNotice.message.content.replace('completed', 'failed')
  expect(view(receipt, { type: 'user', message: { content } })).toBe('failed')
})
