import { expect, it } from 'vitest'
import { toolElapsed } from '../taskTime'
import { subtaskNote } from '../claude'
import { Feed, formatValue, liveGroupFor, outputImages, outputText, type Group } from './feed'
import {
  changeLines,
  currentTitle,
  liveAction,
  liveCaption,
  toolGlyph,
  pendingAction,
  relativePath,
  summarize,
  target,
  toolInput,
  toolName,
} from './detail'

it('shortens project paths without disguising external targets', () => {
  expect(relativePath('D:\\Code\\Project\\src\\app.ts', 'd:/code/project')).toBe('src/app.ts')
  expect(relativePath('D:/Code/ProjectA/secret', 'D:/Code/Project')).toBe('D:/Code/ProjectA/secret')
  expect(relativePath('/app/../secret', '/app')).toBe('/app/../secret')
})

it('names the file operation and question in a mixed fold', () => {
  const rows = new Feed().update([
    assistant(use('w', 'Write', { file_path: 'demo.ts' }), use('q', 'AskUserQuestion')),
  ])
  const summary = summarize((rows[0] as Group).actions, 'zh')
  expect(summary.caption).toContain('写入 1 个文件')
  expect(summary.caption).toContain('提问 1 次')
})

const assistant = (...content: any[]) => ({ type: 'assistant', message: { content } })
const text = (text: string) => ({ type: 'text', text })
const use = (id: string, name = 'Read', input: any = {}) => ({ type: 'tool_use', name, input, id })
const result = (id: string, output = 'ok', is_error = false) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error }] },
})
const stream = (type: string, extra = {}, index = 0) => ({
  type: 'stream_event',
  event: { type, index, ...extra },
})
const start = (content_block: any, index = 0) => stream('content_block_start', { content_block }, index)
const delta = (value: string, index = 0) =>
  stream('content_block_delta', { delta: { type: 'text_delta', text: value } }, index)
const partial = (partial_json: string) =>
  stream('content_block_delta', { delta: { type: 'input_json_delta', partial_json } })

it('keeps manual subtask reports outside an active parent tool group, even after replay', () => {
  const feed = new Feed()
  const events: any[] = [assistant(use('first'))]
  const group = liveGroupFor(feed.display(events, true), true)!
  events.push({ type: 'ccg_subtask', status: 'completed', id: 'child', text: 'Check', output: 'ok' })
  expect(liveGroupFor(feed.display(events, true), true)?.key).toBe(group.key)
  expect(feed.subtaskResults[0].subtask).toMatchObject({ id: 'child', output: 'ok' })
  events.push(result('first'), assistant(use('second')))
  expect(liveGroupFor(feed.display(events, true), true)?.actions.map((a) => a.toolUseId)).toEqual([
    'first',
    'second',
  ])
  const next = { type: 'user', uuid: 'next', message: { content: 'Next' } }
  events.push(result('second'), assistant(text('Done')), next)
  expect(feed.update(events).slice(-2)).toMatchObject([
    { kind: 'notice', text: 'Check' },
    { kind: 'user', text: 'Next' },
  ])
  expect(feed.subtaskResults).toEqual([])
  const meta = {
    type: 'user',
    isMeta: true,
    message: {
      content:
        '[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\n' + subtaskNote('Check', 'first\nsecond'),
    },
  }
  expect(feed.update([meta, next])[0]).toMatchObject({
    kind: 'notice',
    text: 'Check',
    subtask: { output: 'first\nsecond' },
  })
  expect(feed.update([{ ...meta, isMeta: false }])[0].kind).toBe('user')
})

it.each([
  ['Edit', 'C:\\Users\\me\\.claude\\projects\\D--demo\\memory\\MEMORY.md', 'Memory'],
  ['Write', '/home/me/.claude/projects/demo/memory/topic.md', 'Memory'],
  ['Read', '.claude/agent-memory/notes/decisions.md', 'Memory'],
  ['Read', 'docs/memory/overview.md', 'Read'],
  ['Read', 'calib.png', 'Image'],
  ['Read', 'D:\\项目\\封面.JPEG', 'Image'],
  ['Read', 'calib.png.txt', 'Read'],
  ['Write', 'calib.png', 'Write'],
  ['Edit', 'src/memory/allocator.ts', 'Edit'],
  ['Bash', 'memory/MEMORY.md', 'Bash'],
])('chooses the correct icon for %s on %s without altering tool semantics', (name, file_path, glyph) => {
  const group = new Feed().update([assistant(use('t', name, { file_path }))])[0] as Group
  expect(toolGlyph(group.actions[0])).toBe(glyph)
  expect(group.actions[0].name).toBe(name)
})

it('holds the last caption through an escaped quote until the next description closes', () => {
  const feed = new Feed()
  const events: any[] = [
    assistant(use('a', 'Bash', { command: 'secret', description: 'Inspect project' })),
    result('a'),
    start(use('b', 'PowerShell')),
    partial('{"command":"secret","description":"Check \\"project\\"'),
  ]
  const caption = () => {
    const group = feed.update(events)[0] as Group
    return liveCaption(group, liveAction(group)!, 'en', '')
  }
  expect(caption()).toMatchObject({ item: { toolUseId: 'a' }, label: 'Inspect project' })
  events.push(partial(' settings"'))
  expect(caption()).toMatchObject({ item: { toolUseId: 'b' }, label: 'Check "project" settings' })
  events.push(partial('}'), result('b'))
  expect(caption()).toMatchObject({ item: { toolUseId: 'b' }, label: 'Check "project" settings' })
})

it.each([
  ['Read', 'file_path'],
  ['Write', 'file_path'],
  ['Grep', 'pattern'],
  ['Agent', 'description'],
  ['WebSearch', 'query'],
  ['TaskCreate', 'subject'],
])('does not stream a partial %s subject into the status', (name, key) => {
  const feed = new Feed()
  const events: any[] = [start(use('s', name)), partial('{"' + key + '":"proj')]
  const title = () => currentTitle((feed.update(events)[0] as Group).actions[0], 'en')
  expect(title()).toBe('')
  events.push(partial('ect"'))
  expect(title()).toContain('project')
})

it('keeps manual input and tool receipts but skips live and saved Skill instructions', () => {
  const body = '# Workflow authoring reference'
  const user = (body: string) => ({ type: 'user', message: { content: [text(body)] } })
  const rows = new Feed().update([
    user(
      '<command-message>test</command-message>\n<command-name>/test</command-name>\n<command-args>demo</command-args>',
    ),
    assistant(use('skill', 'Skill')),
    { ...result('skill'), isSynthetic: true },
    { ...user(body), isSynthetic: true },
    { ...user(body), isMeta: true, turnCompanion: true },
    user(body),
  ])
  expect(rows).toMatchObject([
    { kind: 'user', text: '/test demo' },
    { kind: 'group', actions: [{ name: 'Skill', done: true, output: 'ok' }] },
    { kind: 'user', text: body },
  ])
})

it('keeps a fold live after each result and until prose, even between streamed blocks', () => {
  const feed = new Feed()
  const events: any[] = [assistant(use('read')), result('read')]
  const live = () => liveGroupFor(feed.update(events), true)
  const first = live()!
  expect(pendingAction(first.actions)).toBeUndefined()
  events.push(start(text('')), delta(' '), start(use('run', 'Bash'), 1))
  expect(live()?.key).toBe(first.key)
  events.push(result('run'), assistant({ type: 'thinking' }))
  expect(live()?.key).toBe(first.key)
  events.push(assistant(text('Ready')))
  expect(live()).toBeUndefined()
  expect(summarize((feed.update(events)[0] as Group).actions, 'en').caption).toBe('1 read  ·  1 command')
})

it('keeps a Read receipt through thinking until a new call or actual prose arrives', () => {
  const feed = new Feed()
  const events: any[] = [start(use('a')), partial('{"file_path":"D:\\\\projects\\\\private')]
  const label = () => {
    const group = liveGroupFor(feed.display(events, true), true)
    return group && currentTitle(liveAction(group)!, 'zh')
  }
  expect(label()).toBe('')
  events.push(partial('\\\\配置.ts","limit":30}'))
  expect(label()).toBe('正在读取 配置.ts')
  events.push(result('a', 'private file contents'), assistant({ type: 'thinking' }))
  expect(label()).toBe('已读取 配置.ts')
  events.push(assistant(use('b', 'Grep', { pattern: 'hello', path: '/private/file' })))
  expect(label()).toBe('正在搜索 hello')
  events.push(result('b'), start(text('')))
  expect(label()).toBe('已搜索 hello')
  events.push(delta('Found it'))
  expect(label()).toBeUndefined()
})

it('tracks the last returning call, not the last started one, after parallel tools settle', () => {
  const feed = new Feed()
  const events: any[] = [
    assistant(
      use('a', 'Read', { file_path: '/outside/path/readme.md' }),
      use('b', 'Bash', { command: 'echo secret', description: 'Review build results' }),
    ),
    result('b'),
  ]
  const label = () => currentTitle(liveAction(feed.update(events)[0] as Group)!, 'en')
  expect(label()).toBe('Reading readme.md')
  events.push(result('a'))
  expect(label()).toBe('Read readme.md')
  events.push(
    assistant(use('c', 'Bash', { command: 'echo secret', description: 'Check results' })),
    result('c'),
  )
  expect(label()).toBe('Check results')
})

it.each([
  ['Read', { path: 'src/a.txt' }, 'Read a.txt'],
  ['Write', { file_path: '/other/b.txt', content: 'hidden' }, 'Wrote b.txt'],
  ['NotebookEdit', { notebook_path: 'notebooks/report.ipynb' }, 'Edited report.ipynb'],
  ['PowerShell', { command: 'Get-Content private.txt' }, ''],
  ['Monitor', { command: 'node secret.js', description: 'Watch changes' }, 'Watch changes'],
  ['Workflow', { scriptPath: 'C:/hidden/workflows/review-wf_abcdef.js' }, 'Started workflow review'],
  ['Agent', { description: 'Review tests', prompt: 'secret' }, 'Delegated Review tests'],
  ['ToolSearch', { query: 'select:mcp__secret__lookup' }, 'Looked up tools'],
  ['WebFetch', { url: 'https://hidden:secret@example.org/page?token=private' }, 'Fetched example.org'],
  ['WebSearch', { query: 'local weather' }, 'Searched the web for local weather'],
  ['Glob', { pattern: '**/*.{js,ts}' }, 'Looked for files'],
  ['mcp__docs__find_page', { command: 'raw', query: 'secret' }, 'Used docs · find page'],
  ['OtherTool', { value: 'secret' }, 'Used OtherTool'],
] as const)('describes a settled %s without its raw input', (name, input, title) => {
  const actions = new Feed().update([assistant(use('id', name, input)), result('id')])
  expect(currentTitle(liveAction(actions[0] as Group)!, 'en')).toBe(title)
})

it('does not report an unsuccessful read as successful', () => {
  const events = [
    assistant(use('a', 'Read', { file_path: '/outside/notes' })),
    result('a', 'error', true),
  ]
  const group = new Feed().update(events)[0] as Group
  expect(currentTitle(liveAction(group)!, 'zh')).toBe('未能读取 notes')
})

it('keeps the outstanding action visible when parallel tools finish out of order', () => {
  const feed = new Feed()
  const events: any[] = [
    assistant(use('run', 'Bash', { command: 'sleep 2', description: 'Watch the build' }), use('r')),
    result('r'),
    { type: 'user', priority: 'next', message: { content: 'Narrow down the test' } },
  ]
  const group = liveGroupFor(feed.update(events), true)!
  expect(currentTitle(pendingAction(group.actions)!, 'en')).toBe('Watch the build')
  expect(liveGroupFor(feed.update(events), false)).toBeUndefined()
  events.push(result('run'))
  expect(liveGroupFor(feed.update(events), true)).toBeUndefined()
})

it('does not reactivate a closed fold while a new turn is being submitted', () => {
  const events = [assistant(use('r')), result('r'), { type: 'result', result: '' }]
  expect(liveGroupFor(new Feed().update(events), true)).toBeUndefined()
})

it.each(['Bash', 'PowerShell', 'Monitor'])(
  'uses streamed %s descriptions without flashing commands',
  (name) => {
    const feed = new Feed()
    const events: any[] = [start(use('s', name)), partial('{"command":"echo hidden"')]
    const action = () => (feed.update(events)[0] as Group).actions[0]
    expect(currentTitle(action(), 'zh')).toBe('')
    expect(currentTitle(action(), 'en')).toBe('')
    events.push(partial(',"description":"检查项目'))
    expect(currentTitle(action(), 'zh')).toBe('')
    events.push(assistant(use('s', name, { command: 'echo hidden', description: '检查项目构建结果' })))
    expect(currentTitle(action(), 'en')).toBe('检查项目构建结果')
    expect(toolInput(action()).command).toBe('echo hidden')
  },
)

it('replays each steered prompt once, including block arrays in CLI history', () => {
  const event = {
    type: 'attachment',
    attachment: {
      type: 'queued_command',
      commandMode: 'prompt',
      source_uuid: 's',
      prompt: [text('调整指令')],
    },
  }
  const original = { type: 'user', uuid: 's', message: { content: '调整指令' } }
  for (const inputs of [[event], [event, original], [original, event]]) {
    expect(new Feed().update(inputs)).toMatchObject([{ kind: 'user', text: '调整指令' }])
  }
})

it('never hides intermediate assistant text, even within one message', () => {
  const rows = new Feed().update([
    assistant(text('one'), use('read'), use('list', 'ListAgents')),
    result('read'),
    assistant({ type: 'thinking' }, use('invisible', 'ListPeers')),
    assistant(text('two'), use('edit', 'Edit')),
    result('list'),
    result('edit'),
    assistant(text('three')),
  ])
  expect(rows.map((r) => (r.kind === 'group' ? r.actions.map((a) => a.name) : r.text))).toEqual([
    'one',
    ['Read', 'ListAgents', 'Thinking', 'ListPeers'],
    'two',
    ['Edit'],
    'three',
  ])
  expect((rows[1] as Group).actions[1].output).toBe('ok')
})

it('reconciles stream, canonical assistant and final result without duplicating text or tools', () => {
  const rows = new Feed().update([
    stream('message_start', { message: { id: 'm1' } }),
    start(text('')),
    delta('First '),
    delta('reply'),
    stream('content_block_stop'),
    assistant(text('First reply.')),
    start(use('r'), 1),
    assistant(use('r', 'Read', { file_path: 'file.txt' })),
    result('r'),
    start(text(''), 2),
    delta('OK', 2),
    assistant(text('OK')),
    { type: 'result', result: 'OK' },
  ])
  expect(rows).toMatchObject([
    { text: 'First reply.' },
    { actions: [{ name: 'Read', input: { file_path: 'file.txt' }, done: true }] },
    { text: 'OK' },
  ])
})

it('keeps each canonical block with the same message ID arriving before content_block_stop', () => {
  const f = new Feed()
  const events: any[] = [stream('message_start', { message: { id: 'same' } })]
  const blocks = [text('first'), use('t', 'Read'), text('second')]
  blocks.forEach((b, i) => {
    const initial = b.type === 'text' ? text('') : b
    events.push(start(initial, i))
    if ('text' in b) events.push(delta(b.text, i))
    f.update(events)
    events.push({ type: 'assistant', uuid: 'uuid-' + i, message: { id: 'same', content: [b] } })
    events.push(stream('content_block_stop', {}, i))
    f.update(events)
  })
  expect(f.update(events)).toMatchObject([
    { text: 'first' },
    { actions: [{ name: 'Read' }] },
    { text: 'second' },
  ])
})

it('preserves the previous snapshot while input and results arrive', () => {
  const feed = new Feed()
  const events: any[] = [start(use('w', 'Write')), partial('{"file_path":"a.txt","content":"A\\n\\u4')]
  const a = feed.update(events)[0] as Group
  events.push(partial('e00\\"Q\\'), partial('"\\"'), partial('"}'))
  const b = feed.update(events)[0] as Group
  expect(toolInput(a.actions[0])).toEqual({ file_path: 'a.txt', content: 'A\n' })
  expect(toolInput(b.actions[0]).content).toBe('A\n一"Q""')
  events.push(assistant(use('w', 'Write', { content: 'final' })), result('w'))
  const c = feed.update(events)[0] as Group
  expect(c.actions[0]).toMatchObject({ done: true, input: { content: 'final' } })
  expect(c.actions[0].partial).toBeUndefined()
  expect(a.actions[0].done).toBeUndefined()
  expect(b.actions[0].done).toBeUndefined()
})

it('keeps child tools and late receipts in their own agent timelines', () => {
  const agent = 'parent'
  const child = [
    { ...assistant(text('Child note'), use('test', 'Bash')), parent_tool_use_id: 'child' },
    { ...result('test', 'blocked', true), parent_tool_use_id: 'child' },
  ]
  const rows = new Feed().update([
    assistant(use(agent, 'Agent')),
    { ...assistant(use('child', 'Agent')), parent_tool_use_id: agent },
    assistant(text('Main reply')),
    ...child,
    result('child'),
    result(agent),
    assistant(use('new', 'Read')),
  ])
  expect(rows).toMatchObject([
    { actions: [{ name: 'Agent', toolUseId: agent, done: true }] },
    { text: 'Main reply' },
    { actions: [{ name: 'Read' }] },
  ])
  expect(summarize((rows[0] as Group).actions, 'en')).toMatchObject({ tools: 1 })
  expect(new Feed(true).update(child)).toMatchObject([
    { kind: 'assistant', text: 'Child note' },
    { actions: [{ name: 'Bash', error: true, output: 'blocked' }] },
  ])
})

it('does not let a streaming child steal the main preview or create stray background rows', () => {
  const feed = new Feed()
  const events = [
    assistant(use('agent', 'Agent'), use('main', 'Read', { file_path: 'main.jpg' })),
    result('agent'),
    result('main'),
  ]
  const original = feed.update(events)[0] as Group
  const rows = feed.update([
    ...events,
    { ...start(use('sub', 'Read')), parent_tool_use_id: 'agent' },
    { ...partial('{"file_path":"child.jpg"}'), parent_tool_use_id: 'agent' },
    { type: 'system', subtype: 'task_started', tool_use_id: 'sub', task_id: 'job' },
    { type: 'system', subtype: 'task_notification', task_id: 'job', status: 'completed' },
    result('sub'),
  ])
  expect(rows).toHaveLength(1)
  expect(rows[0]).toBe(original)
  expect(liveAction(original)?.toolUseId).toBe('main')
  expect(feed.update([assistant(use('sub', 'Read')), result('sub')])).toMatchObject([
    { actions: [{ name: 'Read', done: true }] },
  ])
})

it('keeps the main tool receipt when it refers to a child task', () => {
  const rows = new Feed().update([
    assistant(use('agent', 'Agent')),
    { ...assistant(use('sub', 'Bash')), parent_tool_use_id: 'agent' },
    { ...result('sub'), tool_use_result: { backgroundTaskId: 'job' } },
    { type: 'system', subtype: 'task_notification', task_id: 'job', status: 'completed' },
    assistant(use('stop', 'TaskStop')),
    { ...result('stop'), tool_use_result: { taskId: 'job' } },
  ])
  expect(rows).toMatchObject([
    { actions: [{ name: 'Agent' }, { name: 'TaskStop', done: true, output: 'ok' }] },
  ])
})

it('groups new tools, errors and task notifications without extra rows', () => {
  const rows = new Feed().update([
    assistant(use('u', 'FutureTool')),
    result('u', 'error details', true),
    assistant(use('a', 'Agent')),
    { type: 'system', subtype: 'task_started', task_id: 't', tool_use_id: 'a' },
    { type: 'system', subtype: 'task_progress', task_id: 't', description: 'working' },
    { type: 'system', subtype: 'task_notification', task_id: 't', summary: 'done', status: 'completed' },
    { type: 'system', subtype: 'init' },
    { type: 'control_request' },
  ])
  expect(rows).toMatchObject([
    {
      actions: [
        { name: 'FutureTool', error: true, output: 'error details' },
        { name: 'Agent', done: true, progress: 'done' },
      ],
    },
  ])
})

it('replays CLI interruption markers just once and never as a user prompt', () => {
  const feed = new Feed()
  const events = [
    assistant(use('shell', 'Bash')),
    result('shell', 'permission denied', true),
    { type: 'user', message: { content: [text('[Request interrupted by user for tool use]')] } },
    { type: 'ccg_notice', text: '已中断' },
    { type: 'result', result: 'Interrupted' },
  ]
  expect(feed.update(events)).toMatchObject([
    { kind: 'group', actions: [{ error: true, output: 'permission denied' }] },
    { kind: 'notice', interrupted: true },
  ])
  const next = feed.update([
    ...events,
    { type: 'user', message: { content: 'Explain [Request interrupted by user]' } },
    { type: 'user', message: { content: '[Request interrupted by user]' } },
    { type: 'ccg_notice', text: 'Interrupted' },
  ])
  expect(next.slice(2)).toMatchObject([
    { kind: 'user', text: 'Explain [Request interrupted by user]' },
    { kind: 'notice', interrupted: true },
  ])
})

it('replays Insert now as a steer, preserving real stops and ambiguous history', () => {
  const timestamp = '2026-12-31T03:26:43.165Z'
  const marker = {
    type: 'user',
    uuid: 'notice',
    timestamp,
    message: { content: [text('[Request interrupted by user]')] },
  }
  const follow = {
    type: 'user',
    uuid: 'steer',
    parentUuid: marker.uuid,
    sentAtMs: Date.parse(timestamp) - 400,
    message: { content: 'adjust' },
  }
  const feed = new Feed()
  expect(feed.display([marker], false)).toMatchObject([{ kind: 'notice', interrupted: true }])
  expect(feed.display([marker, follow], false)).toMatchObject([
    { kind: 'user', text: 'adjust', steer: true, uuid: 'steer' },
  ])
  for (const changes of [
    { parentUuid: 'other' },
    { sentAtMs: Date.parse(timestamp) + 1 },
    { sentAtMs: undefined },
  ]) {
    expect(new Feed().update([marker, { ...follow, ...changes }])).toMatchObject([
      { kind: 'notice', interrupted: true },
      { kind: 'user', steer: false },
    ])
  }
})

it('keeps concrete error details and tool text without protocol wrappers', () => {
  const markup = '<tool_use_error>file not found</tool_use_error>'
  expect(outputText([text(markup)], 'zh', true)).toBe('file not found')
  expect(outputText(markup, 'en')).toBe(markup)
  expect(outputText('Failed', 'en', true)).toBe('')
  expect(outputText('Failed to open report.txt', 'en', true)).toBe('Failed to open report.txt')
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } }
  expect(outputText([text('diagram'), image], 'en')).toBe('diagram')
  expect(outputImages([image])).toEqual(['data:image/png;base64,AQID'])
  const bad = { ...image, source: { ...image.source, media_type: 'text/html' } }
  expect(outputImages([bad])).toEqual([])
  expect(outputText([bad], 'zh')).toBe('图片无法预览')
  expect(formatValue([{ task: 'First', done: false }], 'zh')).toBe('• task  First\n  done  否')
  expect(toolName('mcp__docs__search', 'en')).toBe('docs · search')
})

it('shows the useful command first without hiding a changed directory', () => {
  const input = { command: 'cd /c/Users/demo/tmp && mkdir -p shots' }
  const bash = { name: 'Bash', role: 'tool' as const, depth: 0, input }
  expect(target(bash, input, 'C:\\Users\\demo\\tmp')).toBe('mkdir -p shots')
  expect(target(bash, input, 'C:\\Users\\demo')).toBe(input.command)
  expect(target(bash)).toBe(input.command)
})

it('keeps human input, drops duplicates, hidden prompts and compaction summaries', () => {
  const user = { type: 'user', message: { content: 'hello' }, uuid: 'user1' }
  const rows = new Feed().update([
    user,
    { ...user },
    { ...user, uuid: 'user2', isReplay: true },
    { type: 'user', isMeta: true, message: { content: 'system' } },
    {
      type: 'user',
      message: { content: 'This session is being continued from a previous conversation. Summary:' },
    },
    {
      type: 'attachment',
      attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'secondary' },
    },
    { type: 'ccg_notice', text: 'stopped' },
  ])
  expect(rows).toMatchObject([{ text: 'hello' }, { text: 'secondary' }, { text: 'stopped' }])
})

it('resets state on a changed transcript and skips whitespace-only boundaries', () => {
  const f = new Feed()
  const rows = f.update([assistant(use('a')), assistant(text('   ')), assistant(use('b'))])
  expect(rows).toHaveLength(1)
  expect(f.update([assistant(text('Next'))])).toMatchObject([{ text: 'Next' }])
  expect(f.update([])).toHaveLength(0)
})

it('keeps only shared row keys across rewinds and undoes late tool results', () => {
  const feed = new Feed()
  const history = [assistant(text('before'), use('a'))]
  const first = feed.update([...history, result('a'), assistant(text('old'))])
  const retained = feed.update(history)
  expect(retained.map((row) => row.key)).toEqual(first.slice(0, 2).map((row) => row.key))
  expect((retained[1] as Group).actions[0].output).toBeUndefined()
  expect((first[1] as Group).actions[0].output).toBe('ok')

  const edited = feed.update([...history, assistant(text('edited'))])
  expect(edited[2].key).not.toBe(first[2].key)
  const again = feed.update([...history, assistant(text('again'))])
  expect(again[0].key).toBe(first[0].key)
  expect(again[2].key).not.toBe(edited[2].key)
})

it('previews line changes before the complete tool input arrives', () => {
  const rows = new Feed().update([
    start(use('w', 'Edit')),
    partial('{"file_path":"a","old_string":"before\\nsame\\na","new_string":"after\\nsame\\nb'),
  ])
  expect(changeLines((rows[0] as Group).actions[0])).toEqual([
    { kind: 'del', text: 'before' },
    { kind: 'add', text: 'after' },
    { kind: 'plain', text: 'same' },
    { kind: 'del', text: 'a' },
    { kind: 'add', text: 'b' },
  ])
})

it('only uses Claude’s summary for one specific tool when it has no explicit description', () => {
  const feed = new Feed()
  const events: any[] = [
    assistant(
      use('a', 'Bash', { command: 'make test' }),
      use('b', 'PowerShell', { command: 'Get-Date', description: 'Read the current time' }),
    ),
  ]
  const summary = (...ids: string[]) => ({
    type: 'tool_use_summary',
    preceding_tool_use_ids: ids,
    summary: 'Check the build',
  })
  const labels = () => (feed.update(events)[0] as Group).actions.map((item) => currentTitle(item, 'en'))
  events.push(summary('a', 'b'))
  expect(labels()).toEqual(['', 'Read the current time'])
  events.push(summary('a'), summary('b'))
  expect(labels()).toEqual(['Check the build', 'Read the current time'])
})

it('does not let background task events steal the live caption after their launcher returned', () => {
  const feed = new Feed()
  const events: any[] = [
    assistant(use('a', 'Bash', { description: 'Start background job' })),
    result('a'),
    { type: 'system', subtype: 'task_started', task_id: 'job', tool_use_id: 'a' },
    assistant(use('b', 'Read', { file_path: 'notes.md' })),
    { type: 'system', subtype: 'task_progress', task_id: 'job', description: 'Still running' },
  ]
  const group = () => feed.update(events)[0] as Group
  expect(group().actions[0]).toMatchObject({ done: true, progress: 'Still running' })
  expect(liveAction(group())?.toolUseId).toBe('b')
  events.push(result('b'), { type: 'system', subtype: 'task_progress', task_id: 'other' })
  expect(liveAction(group())?.toolUseId).toBe('b')
  events.push({ type: 'system', subtype: 'task_notification', task_id: 'job', status: 'completed' })
  expect(liveAction(group())?.toolUseId).toBe('b')
})

it.each(['Bash', 'WebFetch', 'mcp__docs__lookup'])(
  'starts the %s clock after argument streaming and keeps it through the canonical echo',
  (name) => {
    const feed = new Feed()
    const events: any[] = [
      { ...start(use('a', name)), ccgReceivedAt: 1000 },
      partial('{"description":"Check results"}'),
    ]
    const active = () => liveAction(feed.update(events)[0] as Group)!
    expect(active().toolStarted).toBeUndefined()
    events.push({ ...stream('content_block_stop'), ccgReceivedAt: 21000 })
    expect(active().toolStarted).toBe(21000)
    events.push({ ...assistant(use('a', name)), ccgReceivedAt: 23000 })
    const origin = active().toolStarted!
    expect(origin).toBe(21000)
    expect(toolElapsed(origin, 28999)).toBe('')
    expect(toolElapsed(origin, 29000)).toBe('8s')
    expect(toolElapsed(origin, 29999)).toBe('8s')
    expect(toolElapsed(origin, 30000)).toBe('9s')
    expect(toolElapsed(origin, 81000)).toBe('1m 0s')
  },
)

it('times the visible tool group across parallel calls, separate from the turn and previous groups', () => {
  const events = [
    { ...assistant({ type: 'thinking', thinking: 'First' }), ccgReceivedAt: 1000 },
    { ...start(use('a')), ccgReceivedAt: 5000 },
    { ...stream('content_block_stop'), ccgReceivedAt: 7500 },
    { ...assistant(use('a')), ccgReceivedAt: 9000 },
    { ...assistant(use('b')), ccgReceivedAt: 11000 },
    result('b'),
    result('a'),
  ]
  const feed = new Feed()
  expect(liveGroupFor(feed.update(events), true)?.toolsStarted).toBe(5000)
  const next = [
    ...events,
    assistant(text('Checking again.')),
    { ...assistant(use('c')), ccgReceivedAt: 62000 },
  ]
  for (const f of [feed, new Feed()]) {
    expect(liveGroupFor(f.update(next), true)?.toolsStarted).toBe(62000)
  }
})

it('times executable tools by default, never generated changes, requests for input or task notices', () => {
  const timed = [
    'Bash',
    'PowerShell',
    'Read',
    'Glob',
    'Grep',
    'WebSearch',
    'WebFetch',
    'ToolSearch',
    'TaskOutput',
    'Agent',
    'Task',
    'Workflow',
    'Skill',
    'mcp__remote__edit',
    'NewTool',
  ]
  const untimed = [
    'Write',
    'Edit',
    'NotebookEdit',
    'MultiEdit',
    'TodoWrite',
    'TaskCreate',
    'TaskUpdate',
    'AskUserQuestion',
    'EnterPlanMode',
    'ExitPlanMode',
    'StructuredOutput',
  ]
  const group = new Feed().update([
    { ...assistant(...[...timed, ...untimed].map((name) => use(name, name))), ccgReceivedAt: 1000 },
    ...untimed.flatMap((tool_use_id) => [
      { type: 'ccg_tool_decision', tool_use_id, allow: true, ccgReceivedAt: 2000 },
      { type: 'tool_progress', tool_use_id, elapsed_time_seconds: 20, ccgReceivedAt: 23000 },
    ]),
    { type: 'system', subtype: 'task_started', task_id: 'orphan', ccgReceivedAt: 24000 },
  ])[0] as Group
  expect(group.actions.filter((a) => a.toolStarted != null).map((a) => a.name)).toEqual(timed)
})

it('times a server tool between streamed blocks without waiting for the final message', () => {
  const call = { ...use('web', 'web_search'), type: 'server_tool_use' }
  const receipt = { type: 'web_search_tool_result', tool_use_id: 'web', content: [] }
  const events: any[] = [start(call), { ...stream('content_block_stop'), ccgReceivedAt: 1200 }]
  const feed = new Feed()
  const active = () => liveAction(feed.update(events)[0] as Group)!
  expect(active().toolStarted).toBe(1200)
  events.push(start(receipt, 1))
  expect(active().done).toBe(true)
  events.push({ ...assistant(call, receipt), ccgReceivedAt: 11000 })
  expect(active()).toMatchObject({ toolStarted: 1200, done: true })
  expect((feed.update(events)[0] as Group).actions).toHaveLength(1)
})

it('uses the current call for a missing subject and closes a typed MCP result', () => {
  const events: any[] = [
    { ...assistant(use('a', 'Read', { file_path: 'notes.md' })), ccgReceivedAt: 1000 },
    { ...assistant(use('b', 'Agent')), ccgReceivedAt: 9000 },
  ]
  const feed = new Feed()
  const group = () => feed.update(events)[0] as Group
  const caption = liveCaption(group(), liveAction(group())!, 'en', '')
  expect(caption.item.toolUseId).toBe('b')
  expect(caption.label).not.toContain('notes.md')
  events.push(
    { ...assistant({ ...use('m', 'lookup'), type: 'mcp_tool_use' }), ccgReceivedAt: 18000 },
    {
      type: 'user',
      message: { content: [{ type: 'mcp_tool_result', tool_use_id: 'm', content: 'Done' }] },
    },
  )
  expect(group().actions.at(-1)).toMatchObject({ toolStarted: 18000, done: true })
})

it('keeps separate origins for parallel tools, late progress and a remounted feed', () => {
  const feed = new Feed()
  const events: any[] = [
    { ...assistant(use('a', 'mcp__source__query')), timestamp: new Date(40000).toISOString() },
    { ...assistant(use('b', 'Bash')), ccgReceivedAt: 55000 },
  ]
  const active = (source = feed) => liveAction(source.update(events)[0] as Group)!
  const progress = { type: 'tool_progress', tool_use_id: 'a', ccgReceivedAt: 60000 }
  events.push({ ...progress, elapsed_time_seconds: 25 })
  expect(active().toolStarted).toBe(55000)
  events.push(result('b'), { ...progress, elapsed_time_seconds: 8 })
  expect(active()).toMatchObject({ toolUseId: 'a', toolStarted: 35000 })
  expect(active(new Feed()).toolStarted).toBe(35000)
  events.push(result('a'), { ...assistant(use('c', 'Read')), ccgReceivedAt: 65000 })
  expect(active().toolStarted).toBe(65000)
})

it('never includes the approval wait or restarts a denied call after late progress', () => {
  const feed = new Feed()
  const events: any[] = [{ ...assistant(use('a', 'WebFetch')), ccgReceivedAt: 2000 }]
  const decision = { type: 'ccg_tool_decision', tool_use_id: 'a', ccgReceivedAt: 32000 }
  const progress = { type: 'tool_progress', elapsed_time_seconds: 35, ccgReceivedAt: 37000 }
  const active = () => liveAction(feed.update(events)[0] as Group)!
  events.push({ ...decision, allow: true }, { ...progress, tool_use_id: 'a' })
  expect(active()).toMatchObject({ toolStarted: 32000, progress: '5s' })
  events.push({ ...assistant(use('b', 'PowerShell')), ccgReceivedAt: 40000 })
  events.push({ ...decision, tool_use_id: 'b', allow: false, ccgReceivedAt: 42000 })
  events.push(
    { ...progress, tool_use_id: 'b', ccgReceivedAt: 50000 },
    { ...assistant(use('b', 'PowerShell')), ccgReceivedAt: 51000 },
  )
  const group = feed.update(events)[0] as Group
  const denied = group.actions.find((item) => item.toolUseId === 'b')!
  expect(denied).toMatchObject({ toolApproved: false, done: true, error: true })
  expect(denied.toolStarted).toBeUndefined()
  expect(liveAction(group)).toMatchObject({ toolUseId: 'a', toolStarted: 32000 })
})

it('stops an untimed edit immediately when declined, before any tool result', () => {
  const group = new Feed().update([
    assistant(use('edit', 'Edit')),
    { type: 'ccg_tool_decision', tool_use_id: 'edit', allow: false, ccgReceivedAt: 42000 },
  ])[0] as Group
  expect(pendingAction(group.actions)).toBeUndefined()
  expect(liveAction(group)).toMatchObject({ name: 'Edit', done: true, error: true })
})

it('uses actual progress and batch captions without retaining or overwriting unrelated titles', () => {
  const feed = new Feed()
  const events: any[] = [
    assistant(use('a', 'Bash', { description: 'First task' })),
    result('a'),
    assistant(use('b', 'PowerShell', { command: 'private command' })),
  ]
  const caption = () => {
    const group = feed.update(events)[0] as Group
    return liveCaption(group, liveAction(group)!, 'en', '').label
  }
  expect(caption()).toBe('2 commands')
  const progress = { type: 'tool_progress', tool_use_id: 'b', description: 'Validating results' }
  events.push(progress, { type: 'tool_progress', tool_use_id: 'b', elapsed_time_seconds: 3 })
  expect(caption()).toBe('Validating results')
  const batch = {
    type: 'tool_use_summary',
    preceding_tool_use_ids: ['a', 'b'],
    summary: 'Checks finished',
  }
  events.push(batch)
  expect(caption()).toBe('Validating results')
  events.push(result('b'))
  expect(caption()).toBe('Checks finished')
  events.push(assistant(use('c', 'Read', { file_path: 'next.md' })), result('c'), batch)
  expect(caption()).toBe('Read next.md')
})

it.each([
  ['Write', 'file_path'],
  ['Edit', 'path'],
  ['MultiEdit', 'file_path'],
  ['NotebookEdit', 'notebook_path'],
])(
  'finds a late %s path past the preview limit, without reading file contents as a path',
  (name, key) => {
    const feed = new Feed()
    const body = 'x'.repeat(160000) + ' "file_path":"not-the-target.ts"\\'
    const events: any[] = [
      start(use('late', name)),
      partial('{"content":' + JSON.stringify(body) + ',"extra":{"path":"nested.ts"},'),
    ]
    const action = () => (feed.update(events)[0] as Group).actions[0]
    const unknown = action()
    expect(unknown.partial?.length).toBe(131072)
    expect(currentTitle(unknown, 'en')).toBe('')
    const encoded = JSON.stringify(key) + ':"D:\\\\demo\\\\src\\\\\\u62a5告.ts"'
    for (const c of encoded.slice(0, -1)) events.push(partial(c))
    expect(currentTitle(action(), 'zh')).toBe('')
    events.push(partial('"'))
    expect(currentTitle(action(), 'zh')).toBe(name === 'Write' ? '正在写入 报告.ts' : '正在编辑 报告.ts')
    expect(currentTitle(unknown, 'zh')).toBe('')
    events.push(partial('}'), assistant(use('late', name, { content: 'complete' })))
    expect(currentTitle(action(), 'en')).toContain('报告.ts')
    expect(action().partial).toBeUndefined()
  },
)

it('keeps a known path across a partial receipt and respects the final CLI destination', () => {
  const feed = new Feed()
  const events = [
    start(use('a', 'Write', { file_path: 'a.ts' })),
    partial('{"content":"draft"}'),
    assistant(use('a', 'Write', { content: 'draft' })),
  ]
  const title = () => currentTitle((feed.update(events)[0] as Group).actions[0], 'en')
  expect(title()).toBe('Writing a.ts')
  events.push(assistant(use('a', 'Write', { path: 'b.ts', content: 'draft' })))
  expect(title()).toBe('Writing b.ts')
})

it('keeps the tail of a long write when the filename came first and escapes span chunks', () => {
  const feed = new Feed()
  const events: any[] = [
    start(use('w', 'Write')),
    partial('{"file_path":"x.ts","content":"' + 'old\\r\\n'.repeat(20000)),
  ]
  const action = () => (feed.update(events)[0] as Group).actions[0]
  const initial = action()
  events.push(partial('last \\u6'), partial('2a5告\\'), partial('n"}'))
  expect(changeLines(action()).at(-1)?.text).toBe('last 报告')
  expect(changeLines(initial).at(-1)?.text).toBe('old')
  expect(action().writeTail?.dropped).toBe(20001 - 256)
  expect(currentTitle(action(), 'en')).toBe('Writing x.ts')
  events.push(assistant(use('w', 'Write', { file_path: 'x.ts', content: 'final' })))
  expect(action().writeTail).toBeUndefined()
  expect(changeLines(action())[0].text).toBe('final')
})
