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
