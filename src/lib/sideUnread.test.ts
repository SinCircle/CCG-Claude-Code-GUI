import { afterEach, expect, it, vi } from 'vitest'

async function session() {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout })
  vi.stubGlobal('innerWidth', 1400)
  vi.stubGlobal('localStorage', { getItem: () => '' })
  vi.stubGlobal('navigator', { language: 'en' })
  return (await import('./session.svelte')).ui.app
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('marks only unseen workflow changes, never mere running, heartbeats or repeated completion', async () => {
  const app = await session()
  const event = (subtype: string, data: object) =>
    app.consume({ type: 'system', subtype, task_id: 'w', ...data })
  const step = { type: 'workflow_agent', index: 1, phaseIndex: 1, label: 'Inspect', state: 'start' }
  app.side = 'agents'
  app.side = 'workflows'
  app.side = 'question'
  event('task_started', { task_type: 'local_workflow' })
  expect([...app.unread]).toEqual([])
  app.side = 'workflows'
  event('task_progress', { workflow_progress: [step] })
  app.side = 'question'
  event('task_progress', {
    workflow_progress: [{ ...step, state: 'progress', tokens: 75, durationMs: 280, lastProgressAt: 52 }],
  })
  expect([...app.unread]).toEqual([])
  event('task_progress', { workflow_progress: [{ ...step, state: 'done' }] })
  expect([...app.unread]).toEqual(['workflows'])
  app.side = 'workflows'
  expect([...app.unread]).toEqual([])
  app.side = 'agents'
  event('task_updated', { patch: { status: 'completed' } })
  expect([...app.unread]).toEqual(['workflows'])
  app.side = 'workflows'
  app.side = 'agents'
  event('task_notification', { status: 'completed', summary: 'done' })
  expect([...app.unread]).toEqual([])
})

it('routes worker summaries to their owning tab and forgets updates for closed tabs', async () => {
  const app = await session()
  const event = (task_id: string, subtype: string, data: object) =>
    app.consume({ type: 'system', task_id, subtype, ...data })
  app.side = 'agents'
  app.side = 'workflows'
  app.side = 'tasks'
  event('a', 'task_started', { task_type: 'local_agent', description: 'Review' })
  event('a', 'task_progress', { usage: { duration_ms: 123, total_tokens: 300 } })
  expect([...app.unread]).toEqual([])
  event('a', 'task_progress', { summary: 'Three checks finished' })
  expect([...app.unread]).toEqual(['agents'])
  app.side = 'agents'
  app.side = 'tasks'
  event('a', 'task_progress', {
    summary: 'Three checks finished',
    usage: { duration_ms: 456, total_tokens: 500 },
  })
  expect([...app.unread]).toEqual([])
  event('w', 'task_started', { task_type: 'local_agent', workflow_run_id: 'workflow' })
  event('w', 'task_progress', { summary: 'Review finished' })
  expect([...app.unread]).toEqual(['workflows'])
  app.side = ''
  event('a', 'task_notification', { status: 'completed' })
  app.side = 'agents'
  app.side = 'tasks'
  expect([...app.unread]).toEqual([])
})

it('routes monitor output and checklist changes without flagging repeated snapshots', async () => {
  const app = await session()
  app.side = 'tasks'
  app.side = 'monitor'
  app.side = 'question'
  function checklist(id: string) {
    const tool = {
      type: 'tool_use',
      id,
      name: 'TodoWrite',
      input: { todos: [{ content: 'Review', status: 'pending' }] },
    }
    app.consume({ type: 'assistant', message: { content: [tool] } })
    app.consume({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'OK' }] },
    })
    vi.advanceTimersByTime(40)
  }
  checklist('a')
  expect([...app.unread]).toEqual(['tasks'])
  app.side = 'tasks'
  app.side = 'question'
  checklist('b')
  expect([...app.unread]).toEqual([])
  app.consume({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'c', name: 'Monitor' }] },
  })
  app.consume({
    type: 'system',
    subtype: 'task_started',
    task_id: 'm',
    tool_use_id: 'c',
    task_type: 'local_bash',
  })
  expect([...app.unread]).toEqual([])
  app.consume({
    type: 'user',
    message: {
      content: '<task-notification><task-id>m</task-id><event>Ready</event></task-notification>',
    },
  })
  vi.advanceTimersByTime(40)
  expect([...app.unread]).toEqual(['monitor'])
  app.side = 'monitor'
  app.side = 'question'
  app.consume({ type: 'system', subtype: 'task_notification', task_id: 'm', status: 'completed' })
  expect([...app.unread]).toEqual(['monitor'])
  app.side = ''
  expect([...app.unread]).toEqual([])
})

it('notifies only when a side answer arrives offscreen and clears it on selection', async () => {
  const app = await session()
  app.status = 'ready'
  app.caps = { capabilities: ['side_question_message_v1'] }
  vi.spyOn(app, 'control').mockResolvedValue({ response: 'Ready' })
  app.askSide('Status?')
  app.side = 'agents'
  expect([...app.unread]).toEqual([])
  await Promise.resolve()
  expect([...app.unread]).toEqual(['question'])
  app.side = 'question'
  app.askSide('Status again?')
  await Promise.resolve()
  app.side = 'agents'
  expect([...app.unread]).toEqual([])
})
