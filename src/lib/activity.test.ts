import { elapsedLabel } from './taskTime'
import { expect, it } from 'vitest'
import { ActivityList, agentActivity, categories, sessionActivity } from './activity'
import { agentHierarchy, agentRows, updateTasks } from './agents'
import { activeJobSection, JobIndex } from './jobs'
import { WorkflowIndex } from './workflows'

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

it('shows detached Bash and PowerShell jobs only during a break in the main turn', () => {
  const title = 'Start preview server'
  const events = [
    tool('first', 'Bash', title, 'npm run dev'),
    tool('second', 'PowerShell', title, 'pwsh start.ps1'),
  ]
  const snapshot = {
    subtype: 'background_tasks_changed',
    tasks: [
      { ...start('job1'), tool_use_id: 'first' },
      { ...start('job2'), tool_use_id: 'second' },
    ],
  }
  const index = new JobIndex()
  let tasks = updateTasks({}, snapshot)
  const rows = (busy: boolean) =>
    sessionActivity(tasks, index.update(events, tasks), [], '', undefined, 'en', [], !busy)
  expect(categories).toContain('commands')
  expect(rows(true)).toEqual([])
  expect(rows(false)).toMatchObject([
    { category: 'commands', key: 'job:job2', target: 'job2', detail: title },
    { category: 'commands', key: 'job:job1', target: 'job1', detail: title },
  ])
  expect(rows(true)).toEqual([])
  tasks = updateTasks(tasks, { ...snapshot, tasks: snapshot.tasks.slice(0, 1) })
  expect(rows(false)).toMatchObject([{ target: 'job1' }])
  tasks = updateTasks(tasks, { subtype: 'task_notification', task_id: 'job1', status: 'completed' })
  expect(rows(false)).toEqual([])
})

it('keeps foreground, paused and child-agent commands out of the main footer while idle', () => {
  const events = [
    { ...tool('child', 'Bash', 'Check docs', 'npm test'), parent_tool_use_id: 'agent' },
    tool('monitor', 'Monitor', 'Watch logs', 'tail -f log'),
  ]
  const tasks = [
    { ...start('child'), is_backgrounded: true },
    { ...start('paused'), is_backgrounded: true, status: 'paused' },
    { ...start('tracked'), is_backgrounded: false },
    { ...start('monitor'), is_backgrounded: true },
  ].reduce(updateTasks, {})
  const jobs = new JobIndex().update(events, tasks)
  expect(sessionActivity(tasks, jobs, [], '', undefined, 'en', [], true)).toMatchObject([
    { category: 'monitor', target: 'monitor', detail: 'Watch logs' },
  ])
})

it('shows a late monitor title from the side panel immediately and keeps it across tool changes', () => {
  const list = new ActivityList()
  const index = new JobIndex()
  const tasks = updateTasks({}, { ...start('job', 'monitor'), tool_use_id: 'call' })
  const initial = sessionActivity(tasks, index.update([], tasks), [], '')
  list.update(initial, 0)
  list.update(initial, 120)
  expect(list.rows[0].detail).toBe('')
  const title = 'Search for example project folders'
  const events = [tool('call', 'Monitor', title, 'find . -name instances')]
  const jobs = index.update(events, tasks)
  expect(jobs[0].title).toBe(title)
  expect(list.update(sessionActivity(tasks, jobs, [], ''), 130)).toBe(0)
  expect(list.rows[0]).toMatchObject({ target: 'job', detail: jobs[0].title })
  const shown = list.rows
  events.push(tool('next', 'PowerShell', 'Check server', 'Get-Process'))
  list.update(sessionActivity(tasks, index.update(events, tasks), [], ''), 145)
  expect(list.rows).toBe(shown)
})

it('separates checklist, non-shell tasks, background commands and monitors after tool matching', () => {
  const events = [
    tool('a', 'Monitor', 'Watch build logs', 'tail -f /tmp/log'),
    tool('b', 'Bash', 'Start preview server', 'npm run preview'),
    tool('c', 'PowerShell', 'Run integration tests', 'pwsh test.ps1'),
  ]
  const index = new JobIndex()
  let tasks = [start('a'), start('b'), start('c'), start('d', 'remote_job')].reduce(updateTasks, {})
  const jobs = index.update(events, tasks)
  const rows = sessionActivity(
    tasks,
    jobs,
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
  expect(rows).toHaveLength(4)
  expect(jobs.filter((job) => activeJobSection(job) === 'commands')).toMatchObject([
    { id: 'c', title: 'Run integration tests' },
    { id: 'b', title: 'Start preview server' },
  ])
  expect(rows.find((r) => r.category === 'monitor')).toMatchObject({
    target: 'a',
    detail: 'Watch build logs',
  })
  tasks = updateTasks(tasks, { subtype: 'task_updated', task_id: 'c', status: 'paused' })
  tasks = updateTasks(tasks, { subtype: 'task_notification', task_id: 'a', status: 'completed' })
  const next = index.update(events, tasks)
  expect(next.filter((job) => activeJobSection(job) === 'commands')).toMatchObject([
    { id: 'b', title: 'Start preview server' },
  ])
  expect(sessionActivity(tasks, next, [], '')).toMatchObject([{ target: 'd' }])
})

it('keeps shell sources, paths, output and side questions out of the footer', () => {
  const events = [
    tool('a', 'Bash', 'sleep 30', 'sleep 30'),
    tool('b', 'PowerShell', 'Check C:\\work\\private.txt', 'Get-Content private.txt'),
  ]
  const tasks = updateTasks(
    {},
    {
      subtype: 'background_tasks_changed',
      tasks: [start('a'), start('b'), { ...start('c'), description: 'npm run dev', summary: 'log' }],
    },
  )
  const jobs = new JobIndex().update(events, tasks)
  const rows = sessionActivity(tasks, jobs, [], 'Private question', undefined, 'en', [], true)
  expect(rows.map((r) => r.category)).toEqual(['commands', 'commands', 'commands', 'question'])
  expect(rows.every((r) => r.detail === '')).toBe(true)
})

it('keeps each description short and single-line even before messages arrive', () => {
  const tasks = updateTasks(
    {},
    {
      ...start('cmd', 'remote_job'),
      description: '启动预览服务\nnpm run dev',
    },
  )
  const items = [
    { id: '1', subject: 'Ignored', status: 'completed' },
    { id: '2', subject: 'Test '.repeat(40), status: 'pending' },
  ] as const
  const rows = sessionActivity(tasks, new JobIndex().update([], tasks), items, '')
  expect(rows).toHaveLength(2)
  expect(rows.find((r) => r.target === 'cmd')?.detail).toBe('启动预览服务')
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

it('keeps workflow code lists from snapshots and shows a distinct progress label only once', () => {
  const title = 'R08/09/11/13 片尾字幕4K'
  const tasks = updateTasks(
    {},
    {
      subtype: 'background_tasks_changed',
      tasks: [
        { task_id: 'a', task_type: 'local_workflow', description: title, summary: title },
        { task_id: 'b', task_type: 'local_workflow', description: title, summary: '检查字幕' },
        { task_id: 'c', task_type: 'local_workflow', workflow_name: 'A/B review' },
        { task_id: 'd', task_type: 'local_workflow', description: '核对视频/音频时间轴' },
      ],
    },
  )
  expect(sessionActivity(tasks, [], [], '')).toMatchObject([
    { target: 'a', name: undefined, detail: title },
    { target: 'b', name: title, detail: '检查字幕' },
    { target: 'c', name: undefined, detail: 'A/B review' },
    { target: 'd', name: undefined, detail: '核对视频/音频时间轴' },
  ])
})

it('joins a late workflow receipt to its live task without a tool ID or a new visibility delay', () => {
  const title = 'R08/09/11/13 片尾字幕4K'
  const tasks = updateTasks(
    {},
    {
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'live', task_type: 'local_workflow' }],
    },
  )
  const receipt = (taskId: string, summary: string) => ({
    type: 'user',
    tool_use_result: { taskType: 'local_workflow', taskId, summary },
    message: { content: [{ type: 'tool_result', tool_use_id: 'call-' + taskId }] },
  })
  const index = new WorkflowIndex()
  const list = new ActivityList()
  const rows = (events: unknown[]) =>
    sessionActivity(tasks, [], [], '', undefined, 'en', index.update(events, tasks))
  const initial = rows([])
  list.update(initial, 0)
  list.update(initial, 120)
  expect(list.rows[0].detail).toBe('')
  const events = [receipt('live', title), receipt('old', 'Historical run')]
  expect(list.update(rows(events), 130)).toBe(0)
  expect(list.rows).toMatchObject([{ key: 'workflows:live', target: 'live', detail: title }])
})

it('keeps paths and shell commands out of workflow titles and progress', () => {
  const unsafe = [
    'C:\\private\\file',
    '/tmp/notes',
    'src/main.ts',
    'SRC/PRIVATE',
    'npm run dev',
    'sleep 30',
  ]
  const tasks = unsafe
    .map((description, i) => ({
      ...start(String(i), 'local_workflow'),
      description,
      summary: 'git status',
      command: 'sleep 30',
    }))
    .reduce(updateTasks, {})
  const runs = new WorkflowIndex().update([], tasks)
  const rows = sessionActivity(tasks, [], [], '', undefined, 'en', runs)
  expect(rows).toHaveLength(unsafe.length)
  expect(rows.every((row) => !row.name && !row.detail)).toBe(true)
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

it('keeps surviving rows stable while inserting a new job and updating a description', () => {
  const list = new ActivityList()
  const rows = (...ids: string[]) => ids.map((key) => ({ key, category: 'tasks' as const, detail: key }))
  list.update(rows('a', 'b', 'c', 'd'), 0)
  list.update(rows('a', 'b', 'c', 'd'), 120)
  const original = list.rows
  list.update(rows('d', 'c', 'a', 'b'), 140)
  expect(list.rows).toBe(original)
  list.update(rows('a', 'd', 'c'), 160)
  expect(list.rows.map((row) => row.key)).toEqual(['a', 'c', 'd'])
  const next = rows('d', 'new', 'a', 'c')
  next[0].detail = 'Updated'
  expect(list.update(next, 180)).toBe(120)
  list.update(next, 300)
  expect(list.rows.map((row) => row.key)).toEqual(['a', 'new', 'c', 'd'])
  expect(list.rows.at(-1)?.detail).toBe('Updated')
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
  const rows = sessionActivity(
    tasks,
    index.update(events, tasks),
    [],
    '',
    index.agents.rows(tasks),
    'en',
  )
  expect(rows).toMatchObject([
    { name: 'Reviewer', detail: 'Reading notes.md' },
    { name: 'Editor', detail: 'Run the checks' },
  ])
  const next = sessionActivity(tasks, index.update([], tasks), [], '', index.agents.rows(tasks), 'zh')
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

it('keeps a slash in the launch title across child tools without repeating it as an action', () => {
  const title = 'Reports/整理上月统计数据'
  const events = [tool('a', 'Agent', title, '')]
  const tasks = updateTasks({}, { ...start('a', 'local_agent'), description: title })
  const index = new JobIndex()
  expect(
    sessionActivity(tasks, index.update(events, tasks), [], '', index.agents.rows(tasks)),
  ).toMatchObject([{ name: title, detail: '' }])
  const action = 'Compare CSV/JSON/XML exports and validate the latest data'
  const child = { ...tool('c', 'Bash', action, 'node test.js'), parent_tool_use_id: 'a' }
  const live = [...events, child]
  expect(
    sessionActivity(tasks, index.update(live, tasks), [], '', index.agents.rows(tasks)),
  ).toMatchObject([{ name: title, detail: action }])
  const row = agentRows(live, tasks, [], true)[0]
  expect(agentActivity(row, 'en')).toEqual({ name: title, detail: action, glyph: 'Bash' })
})

it('keeps slash-separated terms in agent progress but excludes paths, URLs and commands', () => {
  const agent = { title: 'Review reports', lastTool: 'Bash' }
  const detail = (progress: string) => agentActivity({ ...agent, progress }, 'zh').detail
  expect(detail('核对视频/音频时间轴')).toBe('核对视频/音频时间轴')
  for (const progress of ['Open /tmp/log', 'src/main.ts', 'Visit https://example.org', 'git status'])
    expect(detail(progress)).toBe('Bash')
})

it('uses a delayed tool description only for its own agent call', () => {
  const tasks = updateTasks({}, { ...start('a', 'local_agent'), description: 'Review reports' })
  const call = (id: string) => ({ ...tool(id, 'Bash', '', 'sleep 30'), parent_tool_use_id: 'a' })
  const progress = (id: string, description: string) => ({
    type: 'tool_progress',
    parent_tool_use_id: 'a',
    tool_use_id: id,
    description,
  })
  const caption = 'Compare CSV/JSON exports'
  const events = [
    call('old'),
    {
      type: 'stream_event',
      parent_tool_use_id: 'a',
      event: {
        type: 'content_block_start',
        content_block: { type: 'tool_use', id: 'new', name: 'Bash', input: {} },
      },
    },
    progress('new', caption),
    call('new'),
    progress('new', ''),
    progress('old', 'Stale description'),
  ]
  const row = agentRows(events, tasks, [], true)[0]
  expect(agentActivity(row, 'en')).toMatchObject({ detail: caption, glyph: 'Bash' })
  const bare = agentRows([call('new')], tasks, [], true)[0]
  expect(agentActivity({ ...bare, progress: 'sleep 30' }, 'en').detail).toBe('Bash')
})

it('uses the tool icon and caption together and discards a stale action on new progress', () => {
  const tasks = updateTasks({}, { ...start('a', 'local_agent'), description: 'Check notes' })
  const events = [
    {
      type: 'assistant',
      parent_tool_use_id: 'a',
      message: {
        content: [
          { type: 'tool_use', name: 'Read', id: 'read', input: { file_path: '/work/MEMORY.md' } },
        ],
      },
    },
  ]
  const current = (snapshot: typeof tasks) =>
    agentActivity(agentRows(events, snapshot, [], true)[0], 'zh')
  expect(current(tasks)).toEqual({
    name: 'Check notes',
    detail: '正在读取 MEMORY.md',
    glyph: 'Memory',
  })
  const next = updateTasks(tasks, {
    subtype: 'task_progress',
    task_id: 'a',
    last_tool_name: 'PowerShell',
    summary: 'Run tests',
  })
  expect(current(next)).toEqual({ name: 'Check notes', detail: 'Run tests', glyph: 'PowerShell' })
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
  expect(
    sessionActivity(tasks, index.update(events, tasks), [], '', index.agents.rows(tasks)),
  ).toMatchObject([
    { name: 'Reviewer', detail: 'Check footnotes' },
    { name: 'Editor', detail: 'Review docs' },
  ])
  expect(agentRows(events, tasks, [], true).map((row) => row.name)).toEqual(['Reviewer', 'Editor'])
  const changed = sessionActivity(tasks, index.update([], tasks), [], '', index.agents.rows(tasks))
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
      type: 'tool_progress',
      parent_tool_use_id: 'missing',
      agent_id: 'child',
      task_description: 'Review docs',
    },
    {
      ...tool('check', 'Bash', 'Check footnotes', 'npm test'),
      parent_tool_use_id: 'missing',
    },
  ]
  const index = new JobIndex()
  expect(
    sessionActivity(tasks, index.update(events, tasks), [], '', index.agents.rows(tasks)),
  ).toMatchObject([{ name: 'Review docs', detail: 'Check footnotes' }])
  expect(agentRows(events, tasks, [], true)).toMatchObject([{ title: 'Review docs' }])
})

it('keeps shell progress out of live agents and history even when it has a parent invocation', () => {
  const shell = {
    ...start('job'),
    tool_use_id: 'command',
    description: 'Extract threads',
    subagent_type: 'general-purpose',
    is_backgrounded: true,
  }
  const events = [
    tool('command', 'Bash', shell.description, 'echo ready'),
    { type: 'tool_progress', parent_tool_use_id: 'command', task_description: shell.description },
    { type: 'system', ...shell },
  ]
  const tasks = updateTasks({}, shell)
  const index = new JobIndex()
  const jobs = index.update(events, tasks)
  expect(jobs).toMatchObject([{ id: 'job', shell: true, background: true }])
  expect(sessionActivity(tasks, jobs, [], '', index.agents.rows(tasks))).toEqual([])
  expect(agentRows(events, tasks, [], true)).toEqual([])
  expect(agentRows(events, {}, [], false)).toEqual([])
})

it('nests synchronous calls under their live caller through registration and completion', () => {
  const events = [
    tool('a', 'Agent', 'Review', ''),
    tool('b', 'Agent', 'Review', ''),
    { ...tool('c', 'Task', 'Child', ''), parent_tool_use_id: 'a' },
    { ...tool('d', 'Agent', 'Grandchild', ''), parent_tool_use_id: 'c' },
  ]
  const tasks = ['a', 'b']
    .map((id) => ({
      ...start('task-' + id, 'local_agent'),
      tool_use_id: id,
    }))
    .reduce(updateTasks, {})
  const index = new JobIndex()
  const list = new ActivityList()
  const rows = (current: typeof tasks) =>
    sessionActivity(current, index.update(events, current), [], '', index.agents.rows(current))
  list.update(rows(tasks), 0)
  list.update(rows(tasks), 120)
  const layout = () => agentHierarchy(list.rows).map(({ row, depth }) => [row.target, depth])
  expect(layout()).toEqual([
    ['task-a', 0],
    ['c', 1],
    ['d', 2],
    ['task-b', 0],
  ])
  const registered = updateTasks(tasks, { ...start('task-c', 'local_agent'), tool_use_id: 'c' })
  expect(list.update(rows(registered), 130)).toBe(0)
  expect(layout()[1]).toEqual(['task-c', 1])
  expect(layout()).toHaveLength(4)
  const finished = updateTasks(registered, {
    subtype: 'task_notification',
    task_id: 'task-c',
    status: 'completed',
  })
  list.update(rows(finished), 140)
  expect(layout()).toEqual([
    ['task-a', 0],
    ['task-b', 0],
  ])
  expect(
    agentRows(events, finished, [], false)
      .filter((row) => row.status === 'running')
      .map((row) => row.key),
  ).toEqual(['a', 'b'])
})

it('resolves late parent task IDs without losing orphaned or cyclic rows', () => {
  const tasks = ['child', 'other', 'parent']
    .map((id) => ({
      ...start(id, 'local_agent'),
      tool_use_id: id + '-call',
    }))
    .reduce(updateTasks, {})
  const list = new ActivityList()
  const rows = sessionActivity(tasks, [], [], '')
  list.update(rows, 0)
  list.update(rows, 120)
  const linked = updateTasks(tasks, {
    subtype: 'task_progress',
    task_id: 'child',
    parent_task_id: 'parent',
  })
  list.update(sessionActivity(linked, [], [], ''), 130)
  expect(agentHierarchy(list.rows).map(({ row, depth }) => [row.target, depth])).toEqual([
    ['other', 0],
    ['parent', 0],
    ['child', 1],
  ])
  const cycle = [
    { key: 'orphan', parent: 'missing' },
    { key: 'a', parent: 'b' },
    { key: 'b', parent: 'a' },
  ]
  expect(agentHierarchy(cycle).map(({ row }) => row.key)).toEqual(['orphan', 'a', 'b'])
})

it('joins archived files to running snapshots without a tool ID', () => {
  const task = { task_type: 'local_agent', task_id: 'snapshot' }
  const file = { id: 'snapshot', toolUseId: 'launch', modified: 12, bytes: 20 }
  expect(agentRows([], { snapshot: task }, [file], false)).toMatchObject([{ status: 'running', file }])
})

it('formats the most recent elapsed time without adding cumulative samples', () => {
  const sample = { started: 1000, usage: { duration_ms: 12500 } }
  expect(elapsedLabel(sample, 8100)).toBe('12s')
  expect(elapsedLabel(sample, 67000)).toBe('1m 6s')
  expect(elapsedLabel(sample)).toBe('12s')
  expect(elapsedLabel({})).toBe('')
})
