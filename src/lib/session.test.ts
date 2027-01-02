import { afterEach, expect, it, vi } from 'vitest'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { confirm } from '@tauri-apps/plugin-dialog'
import { documentFolders } from './documentTab.svelte'

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: vi.fn(), open: vi.fn() }))
vi.mock('./fold/Timeline.svelte', () => ({ default: null }))

async function chat() {
  vi.mocked(invoke).mockResolvedValue(undefined)
  vi.stubGlobal('window', { setTimeout })
  vi.stubGlobal('innerWidth', 1200)
  vi.stubGlobal('localStorage', { getItem: () => '', setItem: vi.fn(), removeItem: vi.fn() })
  vi.stubGlobal('navigator', { language: 'en' })
  const { app } = (await import('./session.svelte')).ui
  app.view = 'chat'
  app.id = 'chat'
  app.cwd = 'D:/project'
  app.status = 'ready'
  vi.spyOn(app, 'control').mockResolvedValue({})
  return app
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('only hands off an active saved turn, never a queued prompt or a stopped chat', async () => {
  const app = await chat()
  const { ui } = await import('./session.svelte')
  app.permission = 'plan'
  app.model = 'sonnet'
  app.effort = 'high'
  await app.turn({ text: 'original request', files: [] })
  const checkpoint = app.checkpoints[0].id
  app.draft.text = 'a different draft'
  expect(ui.restartContext.tasks).toEqual([
    { cwd: app.cwd, id: app.id, checkpoint, permission: 'plan', model: 'sonnet', effort: 'high' },
  ])
  app.sidePending = 'side question'
  expect(ui.mustFinishForUpdate).toBe(true)
  app.sidePending = ''
  app.queue = [{ text: 'next', files: [] }]
  expect(ui.mustFinishForUpdate).toBe(true)
  expect(ui.restartContext.tasks).toEqual([])
  app.queue = []
  await app.interrupt()
  expect(ui.mustFinishForUpdate).toBe(true)
  expect(ui.restartContext.tasks).toEqual([])
  app.consume({ type: 'result', subtype: 'error_during_execution', user_message_uuids: [checkpoint] })
  expect(ui.mustFinishForUpdate).toBe(false)
  expect(ui.restartContext.tasks).toEqual([])
  expect(app.draft.text).toBe('a different draft')
})

it('launches a manual fork without steering, routes approvals by connection and appends only its result', async () => {
  const app = await chat()
  app.caps = { claude_code_version: '2.1.358' }
  app.model = 'sonnet'
  app.permission = 'plan'
  app.effort = 'high'
  await app.turn({ text: 'parent', files: [] })
  const parent = app.checkpoints[0].id
  app.draft = {
    text: '/subtask Check the logs\nand summarize',
    files: [{ name: 'log', path: 'D:/log' }],
  }
  await app.submit()
  const [task] = app.subtasks.values()
  expect(invoke).toHaveBeenCalledWith(
    'start_cli',
    expect.objectContaining({
      generation: task.generation,
      cwd: app.cwd,
      resume: 'chat',
      fork: true,
      subtask: true,
      model: 'sonnet',
      effort: 'high',
      permission: 'plan',
    }),
  )
  expect(app.waitingSteers).toEqual([])
  expect(app.agents.map((r) => r.key)).toEqual([task.id])
  expect(app.mustFinishForUpdate).toBe(true)
  expect(app.draft.text).toBe('')
  const init = { type: 'control_response', response: { request_id: 'ccg-init', subtype: 'success' } }
  task.consume(init)
  task.consume(init)
  const sends = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([key]) => key === 'send_cli')
      .map(([, args]) => args as { generation: number; message: any })
  expect(sends()).toHaveLength(2)
  expect(sends()[1].generation).toBe(task.generation)
  expect(sends()[1].message.message.content[0].text).toBe('@"D:/log"\nCheck the logs\nand summarize')
  const request = {
    type: 'control_request',
    request_id: 'shared',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      tool_use_id: 'private',
      input: { command: 'echo ok' },
    },
  }
  app.consume(request)
  task.consume(request)
  task.consume({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'private', name: 'Bash' }] },
  })
  expect(app.approvals).toHaveLength(2)
  app.consume({ type: 'control_cancel_request', request_id: 'shared' })
  expect(app.approvals[0].ccgSubtask).toBe(task.id)
  await app.reply(app.approvals[0], false)
  expect(sends().at(-1)).toMatchObject({
    generation: task.generation,
    message: { response: { response: { behavior: 'deny' } } },
  })
  expect(app.waitingForInput).toBe(false)
  task.consume({ type: 'result', parent_tool_use_id: 'nested', result: 'ignore' })
  expect(task.running).toBe(true)
  task.consume({ type: 'result', subtype: 'success', result: 'Verified by child' })
  expect(task.running).toBe(false)
  expect(task.row.toolCount).toBe(1)
  expect(app.mustFinishForUpdate).toBe(true)
  expect(app.busy).toBe(true)
  expect(sends()).toHaveLength(3)
  expect(app.events.map((e) => e.type)).toEqual(['user', 'ccg_subtask'])
  app.consume({ type: 'result', subtype: 'success', user_message_uuids: [parent] })
  expect(sends().at(-1)).toMatchObject({
    generation: app.generation,
    message: { uuid: task.id, isSynthetic: true, shouldQuery: false },
  })
  expect(sends().at(-1)?.message.message.content[0].text).toContain('Verified by child')
  expect(app.running).toBe(false)
  await app.turn({ text: 'next', files: [] })
  app.consume({ type: 'result', user_message_uuids: [task.id], num_turns: 0 })
  expect(app.mustFinishForUpdate).toBe(false)
  expect(app.busy).toBe(true)
  expect(app.checkpoints.map((c) => c.title)).toEqual(['parent', 'next'])
  expect(app.events.filter((e) => e.type === 'result')).toHaveLength(1)
  expect(invoke).toHaveBeenCalledWith('stop_cli', { generation: task.generation })
})

it('can stop a single manual child before initialization and ignore its late events', async () => {
  const app = await chat()
  app.id = ''
  for (const text of ['/subtask one', '/subtask two']) {
    app.draft.text = text
    await app.submit()
  }
  const [one, two] = app.subtasks.values()
  expect(app.blocksRestart).toBe(true)
  expect(app.busy).toBe(false)
  expect(vi.mocked(invoke).mock.calls[0][1]).toMatchObject({ resume: null, fork: false, subtask: true })
  one.stop()
  one.consume({ type: 'control_response', response: { request_id: 'ccg-init', subtype: 'success' } })
  one.consume({ type: 'result', result: 'too late' })
  await Promise.resolve()
  expect(invoke).toHaveBeenCalledWith('stop_cli', { generation: one.generation })
  expect(one.row.status).toBe('stopped')
  expect(two.running).toBe(true)
  expect(app.running).toBe(true)
  two.consume({ type: 'ccg_exit', error: 'bad launch' })
  await Promise.resolve()
  expect(two.row.status).toBe('failed')
  expect(app.running).toBe(false)
  expect(app.events.map((e) => e.status)).toEqual(['stopped', 'failed'])
  expect(invoke).not.toHaveBeenCalledWith('send_cli', expect.anything())
})

it('does not forward empty subtask commands or trigger a query on an unverified CLI', async () => {
  const app = await chat()
  app.draft.text = '/subtask'
  await app.submit()
  expect(app.draft.text).toBe('/subtask')
  expect(app.error).toMatch(/task after/)
  expect(invoke).not.toHaveBeenCalled()
  app.draft.text = '/subtask check'
  await app.submit()
  const [task] = app.subtasks.values()
  task.consume({ type: 'result', subtype: 'success', result: 'visible' })
  expect(app.events.at(-1)).toMatchObject({ type: 'ccg_subtask', output: 'visible' })
  expect(invoke).not.toHaveBeenCalledWith('send_cli', expect.anything())
})

it('keeps a fork pending until the next message, and cancels without losing a draft', async () => {
  const app = await chat()
  app.checkpoints = [{ id: 'u', title: 'Original' }]
  const disconnect = vi.spyOn(app, 'disconnect')
  app.draft.text = '/fork'
  const submitted = app.submit()
  app.draft.text = 'A new idea'
  await submitted
  expect(app.pendingBranch).toBe(true)
  expect(app.draft.text).toBe('A new idea')
  expect(app.id).toBe('chat')
  app.draft.text = '/branch'
  await app.submit()
  expect(disconnect).toHaveBeenCalledTimes(1)
  expect(app.draft.text).toBe('')
  app.draft.text = 'Continue here'
  await app.cancelBranch()
  expect(app.pendingBranch).toBe(false)
  expect(app.id).toBe('chat')
  expect(app.draft.text).toBe('Continue here')
})

it('does not stop an active or empty chat to fork it', async () => {
  const app = await chat()
  const disconnect = vi.spyOn(app, 'disconnect')
  app.draft.text = '/fork'
  await app.submit()
  expect(app.error).toMatch(/complete a turn/i)
  app.checkpoints = [{ id: 'u', title: 'Original' }]
  app.busy = true
  app.draft.text = '/fork'
  await app.submit()
  expect(app.error).toMatch(/wait for/i)
  expect(app.busy).toBe(true)
  expect(app.pendingBranch).toBe(false)
  expect(disconnect).not.toHaveBeenCalled()
})

it('opens /hooks locally and reads only the managed hook policy from CLI settings', async () => {
  const app = await chat()
  app.draft.text = '/hooks'
  await app.submit()
  expect(app.panel).toBe('settings')
  expect(app.settingsPage).toBe('hooks')
  expect(invoke).not.toHaveBeenCalled()
  expect(app.control).not.toHaveBeenCalled()
  vi.mocked(app.control).mockResolvedValue({
    managedHooks: { events: ['Stop'], only: true },
  })
  await app.syncSettings()
  expect(app.managedHooks).toEqual({ events: ['Stop'], only: true })
  vi.mocked(app.control).mockResolvedValue({ sources: {}, applied: { model: 'example' } })
  await app.syncSettings()
  expect(app.managedHooks).toBeUndefined()
  expect(app.actualModel).toBe('example')
})

it('opens plugins locally and reloads CLI commands only when the chat is idle', async () => {
  const app = await chat()
  app.draft.text = '/plugin'
  await app.submit()
  expect(app.panel).toBe('settings')
  expect(app.settingsPage).toBe('plugins')
  expect(invoke).not.toHaveBeenCalled()
  app.pluginsChanged(false)
  expect(app.pluginsPending).toBe(true)
  app.busy = true
  await app.reloadPlugins()
  expect(app.control).not.toHaveBeenCalled()
  app.busy = false
  const commands = [{ name: 'demo:go' }]
  vi.mocked(app.control).mockResolvedValue({ commands, agents: [], mcpServers: [{ name: 'demo' }] })
  await app.reloadPlugins()
  expect(app.control).toHaveBeenCalledWith({ subtype: 'reload_plugins' })
  expect(app.caps.commands).toEqual(commands)
  expect(app.mcp).toEqual([{ name: 'demo' }])
  expect(app.pluginsPending).toBe(false)
  expect(app.id).toBe('chat')
})

it('rewinds the goal change along with its command but keeps the previous goal', async () => {
  const app = await chat()
  const original = { type: 'active_goal', value: { condition: 'first' } }
  app.events = [
    original,
    { type: 'active_goal', value: null, sentinel: true },
    { type: 'user', isMeta: true },
    { type: 'user', uuid: 'clear', message: { content: '/goal clear' } },
  ]
  app.checkpoints = [{ id: 'clear', title: '/goal clear' }]
  vi.mocked(app.control).mockResolvedValue({ rewound: true })
  await app.rewindConversation('clear', { text: 'continue', files: [] })
  expect(app.events).toEqual([original])
})

it('uses the saved default only for new chats without an explicit project', async () => {
  const app = await chat()
  const { ui } = await import('./session.svelte')
  app.status = 'off'
  app.defaultProject = 'D:/Inbox'
  expect(localStorage.setItem).toHaveBeenCalledWith('cf:defaultProject', 'D:/Inbox')
  await app.newChat()
  expect(ui.app.cwd).toBe('D:/Inbox')
  await ui.app.enter('D:/Pinned')
  expect(ui.app.cwd).toBe('D:/Pinned')
  ui.app.draft.text = '/clear'
  await ui.app.submit()
  expect(ui.app.cwd).toBe('D:/Pinned')
  ui.app.draft.text = '/new'
  await ui.app.submit()
  expect(ui.app.cwd).toBe('D:/Inbox')
  await ui.app.openLaunch({ mode: 'new', cwd: 'D:/Explicit' })
  expect(ui.app.cwd).toBe('D:/Explicit')
  ui.app.defaultProject = ''
  vi.mocked(invoke).mockResolvedValueOnce('C:/Users/user/.ccg/default-workspace')
  await ui.app.newChat()
  expect(invoke).toHaveBeenCalledWith('default_workspace', { create: true })
  expect(ui.app.cwd).toBe('C:/Users/user/.ccg/default-workspace')
})

it('asks for a folder if the default goes missing and never silently starts elsewhere', async () => {
  vi.mocked(isTauri).mockReturnValue(true)
  const app = await chat()
  app.defaultProject = 'D:/Removed'
  const pick = vi.spyOn(app, 'pick').mockResolvedValue()
  const enter = vi.spyOn(app, 'enter').mockResolvedValue()
  vi.mocked(invoke).mockResolvedValueOnce(false)
  await app.newChat()
  expect(pick).toHaveBeenCalledOnce()
  expect(enter).not.toHaveBeenCalled()
  expect(app.cwd).toBe('D:/project')
})

it('opens folder links directly in Explorer and preserves normal document actions', async () => {
  const app = await chat()
  const cwd = app.cwd
  const folder = 'sample-media\\18_preview_cut\\'
  await app.openDocument(folder)
  vi.mocked(invoke).mockResolvedValueOnce({ kind: 'directory' })
  await app.openDocument('./folder')
  const media = '[ABC] 示例：第一集 [ID123] .mp4'
  await app.openDocument(media)
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['open_directory', { cwd, path: folder }],
    ['preview_document', { cwd, path: './folder' }],
    ['open_directory', { cwd, path: './folder' }],
    ['open_document', { cwd, path: media }],
  ])
  expect(app.side).toBe('')
})

it('retries a not-yet-created folder without flagging the session', async () => {
  const app = await chat()
  vi.mocked(invoke).mockRejectedValueOnce('not_found').mockResolvedValueOnce(undefined)
  await app.openDocument('research/')
  expect(app.error).toContain('Folder not found')
  expect(app.sessionState(app.id)).toBe('')
  app.error = ''
  await app.openDocument('research/')
  expect(app.error).toBe('')
  expect(invoke).toHaveBeenCalledTimes(2)
  vi.mocked(invoke).mockRejectedValueOnce('access_denied')
  await app.openDocument('private/')
  expect(app.sessionState(app.id)).toBe('check')
})

it('keeps a missing project folder out of the current chat status', async () => {
  const app = await chat()
  app.busy = true
  vi.mocked(invoke).mockRejectedValueOnce('not_found')
  await app.exploreProject('D:/removed')
  expect(invoke).toHaveBeenCalledExactlyOnceWith('explore', { cwd: 'D:/removed' })
  expect(app.error).toContain('Folder not found')
  expect(app.sessionState(app.id)).toBe('running')
  vi.mocked(invoke).mockRejectedValueOnce('open_failed')
  await app.exploreProject(app.cwd)
  expect(app.sessionState(app.id)).toBe('check')
})

it('clears a missing drag target after two seconds without changing chat status', async () => {
  vi.useFakeTimers()
  const app = await chat()
  vi.mocked(invoke).mockRejectedValueOnce('not_found')
  expect(await app.transferFile('drag_file', 'docs/资料/')).toBe(false)
  expect(invoke).toHaveBeenCalledWith('drag_file', { cwd: app.cwd, path: 'docs/资料/' })
  expect(app.error).toContain('File or folder not found')
  expect(app.sessionState(app.id)).toBe('')
  vi.advanceTimersByTime(2000)
  expect(app.error).toBe('')
})

it('shows missing file feedback without replacing the chat status', async () => {
  const app = await chat()
  vi.mocked(invoke).mockRejectedValue('not_found')
  await app.openDocument('missing.md')
  expect(app.error).toBe('File not found. Check the path.')
  expect(app.sessionState(app.id)).toBe('')
  app.error = ''
  expect(app.error).toBe('')

  app.busy = true
  await app.openDocument('missing.mp4')
  expect(app.error).toBe('File not found. Check the path.')
  expect(app.sessionState(app.id)).toBe('running')
  app.busy = false
  app.notice = 'action'
  await app.revealDocument('missing.md')
  expect(app.error).toContain('Could not locate')
  expect(app.sessionState(app.id)).toBe('check')
  app.notice = ''
  expect(app.sessionState(app.id)).toBe('')
})

it('gives each missing link two seconds, including repeated clicks on the same link', async () => {
  vi.useFakeTimers()
  const app = await chat()
  vi.mocked(invoke).mockRejectedValue('not_found')
  await app.openDocument('missing.md')
  vi.advanceTimersByTime(1500)
  await app.openDocument('missing.md')
  vi.advanceTimersByTime(1999)
  expect(app.error).toContain('File not found')
  vi.advanceTimersByTime(1)
  expect(app.error).toBe('')

  await app.openDocument('removed/')
  vi.advanceTimersByTime(1999)
  expect(app.error).toContain('Folder not found')
  vi.advanceTimersByTime(1)
  expect(app.error).toBe('')
})

it('cancels the missing-link timer on dismissal or replacement by a lasting error', async () => {
  vi.useFakeTimers()
  const app = await chat()
  vi.mocked(invoke).mockRejectedValue('not_found')
  await app.revealDocument('missing.md')
  vi.advanceTimersByTime(1000)
  app.error = ''
  expect(vi.getTimerCount()).toBe(0)
  await app.openExternal('missing.docx')
  vi.advanceTimersByTime(1000)
  expect(app.error).toContain('File not found')
  app.fail('Connection lost')
  vi.advanceTimersByTime(3000)
  expect(app.error).toBe('Connection lost')
  expect(app.sessionState(app.id)).toBe('check')
})

it('keeps other document failures and unrelated errors visible in history', async () => {
  const app = await chat()
  vi.mocked(invoke).mockRejectedValueOnce('invalid_path')
  await app.openDocument('unavailable.md')
  expect(app.sessionState(app.id)).toBe('check')
  vi.mocked(invoke).mockRejectedValueOnce('not_found')
  await app.openDocument('missing.md')
  expect(app.error).toBe('Only local files are supported.')
  expect(app.sessionState(app.id)).toBe('check')
  app.error = ''
  expect(app.error).toBe('')
  app.fail('not_found')
  expect(app.sessionState(app.id)).toBe('check')
})

it('updates and clears the line target when reopening a document', async () => {
  const app = await chat()
  const path = '文档/笔记.tex'
  const preview = { kind: 'text', content: '', path: app.cwd + '/' + path }
  vi.mocked(invoke).mockResolvedValue(preview)
  for (const line of [723, 10, undefined]) {
    await app.openDocument(path, line)
    expect(invoke).toHaveBeenLastCalledWith('preview_document', { cwd: app.cwd, path })
    expect(app.documentPath).toBe(preview.path)
    expect(app.documents).toHaveLength(1)
    const [tab] = app.documents
    expect(app.side).toBe(tab)
    expect(tab.request.line).toBe(line)
    expect(tab.takePreview()).toEqual(preview)
    expect(tab.takePreview()).toBeUndefined()
  }
})

it('reuses one turn review tab alongside existing files and side chat', async () => {
  const app = await chat()
  const path = 'D:/project/existing.ts'
  vi.mocked(invoke).mockResolvedValueOnce({ kind: 'text', content: 'test', path })
  await app.openDocument(path, 5)
  const [doc] = app.documents
  app.side = 'question'
  const first = { key: 1, fallback: [], tests: [], calls: ['edit1'] }
  const next = { ...first, key: 2, calls: ['edit2'] }
  app.openReview(first)
  app.openReview(first)
  app.openReview(next)
  expect(app.sideTabs).toEqual([doc, 'question', 'review'])
  expect(app.review).toBe(next)
  expect(app.side).toBe('review')
  app.closeTab('review')
  expect(app.review).toBeNull()
  expect(app.side).toBe('question')
  expect(app.documents).toEqual([doc])
  expect(doc.request.line).toBe(5)
})

it('keeps one tab per resolved path alongside side chat and closes the nearest tab', async () => {
  const app = await chat()
  const open = (path: string, line?: number) => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: 'text', content: 'test', path })
    return app.openDocument(path, line)
  }
  app.side = 'question'
  await open('D:/project/front/src/index.ts', 5)
  await open('D:/project/back/src/index.ts', 12)
  const [front, back] = app.documents
  expect([...documentFolders(app.documents).values()]).toEqual(['front/src', 'back/src'])
  await open('d:\\PROJECT\\front\\src\\Index.ts', 6)
  expect(app.sideTabs).toEqual(['question', front, back])
  expect(app.side).toBe(front)
  expect(front.request.line).toBe(6)
  expect(back.request.line).toBe(12)
  app.toggleSide()
  expect(app.side).toBe('')
  app.toggleSide()
  expect(app.side).toBe(front)
  app.closeTab('question')
  expect(app.side).toBe(front)
  app.closeTab(front)
  expect(app.side).toBe(back)
  expect(documentFolders(app.documents).size).toBe(0)
  app.closeTab(back)
  expect(app.side).toBe('')
  expect(app.sideTabs).toEqual([])
  app.toggleSide()
  expect(app.side).toBe('question')
})

it('opens parallel reads in click order without a late read stealing focus or undoing a jump', async () => {
  const app = await chat()
  function delayed(path: string, line: number) {
    let finish!: () => void
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ kind: 'text', content: 'test', path })
      }),
    )
    const opened = app.openDocument(path, line)
    return () => {
      finish()
      return opened
    }
  }
  const a = delayed('a.ts', 10)
  const b = delayed('b.ts', 20)
  await b()
  await a()
  expect(app.documents.map((tab) => tab.path)).toEqual(['a.ts', 'b.ts'])
  expect(app.side).toBe(app.documents[1])
  const older = delayed('a.ts', 30)
  const newer = delayed('A.ts', 40)
  await newer()
  await older()
  expect(app.documents).toHaveLength(2)
  expect(app.side).toBe(app.documents[0])
  expect(app.documents[0].request.line).toBe(40)
  const pending = delayed('c.ts', 50)
  app.collapseSide()
  await pending()
  expect(app.side).toBe('')
  expect(app.documents).toHaveLength(2)
})

it('never retries a rejected folder as a file or application', async () => {
  const app = await chat()
  vi.mocked(invoke).mockRejectedValueOnce('invalid_path')
  await app.openDocument('scripts/run.cmd/')
  expect(invoke).toHaveBeenCalledExactlyOnceWith('open_directory', {
    cwd: app.cwd,
    path: 'scripts/run.cmd/',
  })
})

it('keeps a streamed progress message live when a background snapshot clears mid-message', async () => {
  vi.mocked(isTauri).mockReturnValue(true)
  const app = await chat()
  vi.mocked(invoke).mockResolvedValue(false)
  app.setNotifications(true)
  const { Feed } = await import('./fold/feed')
  const task = { task_id: 'job', task_type: 'local_agent' }
  const start = {
    type: 'stream_event',
    event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  }
  const stream = (text: string) => ({
    type: 'stream_event',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  })
  app.consume({ type: 'user', message: { content: 'start' } })
  app.consume({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'read', name: 'Read' }] },
  })
  app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
  app.consume(start)
  app.consume(stream('Still'))
  app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  app.consume(stream(' working'))
  app.consume({ type: 'assistant', message: { content: 'Still working' } })
  app.consume({ type: 'result', result: 'Still working', queued_turn_count: 0, duration_ms: 4000 })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(app.notice).toBe('')
  expect(vi.mocked(invoke).mock.calls.some(([key]) => key === 'notify_session')).toBe(false)
  const feed = new Feed()
  expect(feed.display(app.events, app.busy).map((row) => row.kind)).toEqual([
    'user',
    'group',
    'assistant',
  ])
  app.consume({ type: 'user', message: { content: '<task-notification>done</task-notification>' } })
  await vi.waitFor(() => expect(app.events.at(-1)?.type).toBe('user'))
  const live = feed.display(app.events, true)
  expect(live.map((row) => row.kind)).toEqual(['user', 'group', 'assistant', 'group'])
  expect(live[2]).toMatchObject({ text: 'Still working' })
  app.consume({ type: 'stream_event', event: { type: 'message_start', message: { id: 'next' } } })
  app.consume(start)
  app.consume(stream('Verified'))
  await vi.waitFor(() => expect(app.events.at(-1)?.type).toBe('stream_event'))
  const report = feed.display(app.events, true)
  expect(report.slice(0, -1)).toEqual(live)
  expect(report.at(-1)).toMatchObject({ kind: 'assistant', text: 'Verified' })
  app.consume({ type: 'result', result: 'Verified', queued_turn_count: 0, duration_ms: 1000 })
  expect(feed.display(app.events, false).map((row) => row.kind)).toEqual([
    'user',
    'process',
    'assistant',
  ])
  await vi.waitFor(() => expect(app.notice).toBe('done'))
  expect(vi.mocked(invoke).mock.calls.filter(([key]) => key === 'notify_session')).toHaveLength(1)
})

it.each(['local_agent', 'local_workflow'])(
  'keeps the full turn visible across a %s wait until the final receipt',
  async (task_type) => {
    const app = await chat()
    const { Feed } = await import('./fold/feed')
    const feed = new Feed()
    const display = () => feed.display(app.events, app.busy)
    const request = { type: 'system', subtype: 'status', status: 'requesting' }
    const result = { type: 'result', subtype: 'success', queued_turn_count: 0, duration_ms: 1000 }
    const tasks = Array.from({ length: 6 }, (_, i) => ({ task_id: 'job-' + i, task_type }))
    const snapshot = (count: number) =>
      app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: tasks.slice(0, count) })
    app.consume(request)
    app.consume({ type: 'user', message: { content: 'start' } })
    app.consume({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'launch', name: 'Agent' }] },
    })
    app.consume({ type: 'user', priority: 'next', message: { content: 'adjust' } })
    snapshot(6)
    app.consume({ type: 'assistant', message: { content: 'collecting', stop_reason: 'end_turn' } })
    app.consume({ ...result, result: 'collecting' })
    expect(app.busy).toBe(false)
    const waiting = display()
    expect(waiting.map((row) => row.kind)).toEqual(['user', 'group', 'user', 'assistant'])
    snapshot(1)
    app.consume(request)
    app.consume({ ...result, result: 'one left' })
    snapshot(0)
    expect(display().map((row) => row.kind)).toEqual(['user', 'group', 'user', 'assistant', 'assistant'])
    app.consume(request)
    app.consume({ type: 'assistant', message: { content: 'verified' } })
    await vi.waitFor(() => expect(app.events.at(-1)?.type).toBe('assistant'))
    const reporting = display()
    expect(reporting.slice(0, waiting.length)).toEqual(waiting)
    expect(reporting.slice(-2)).toMatchObject([{ text: 'one left' }, { text: 'verified' }])
    app.consume({ ...result, result: 'verified' })
    const final = display()
    expect(final.map((row) => row.kind)).toEqual(['user', 'user', 'process', 'assistant'])
    expect(final[1]).toMatchObject({ text: 'adjust' })
    expect(final.at(-1)?.key).toBe(reporting.at(-1)?.key)
  },
)

it('keeps the full report outside one fold when the last wake only closes a monitor', async () => {
  const app = await chat()
  const { Feed } = await import('./fold/feed')
  const feed = new Feed()
  const rows = () => feed.display(app.events, app.busy)
  const request = { type: 'system', subtype: 'status', status: 'requesting' }
  const receipt = { type: 'result', duration_ms: 1000, queued_turn_count: 0 }
  const jobs = ['Bash', 'Monitor'].map((name) => ({
    task_id: 'job-' + name,
    tool_use_id: name,
    task_type: 'local_bash',
  }))
  const finish = (task_id: string) =>
    app.consume({ type: 'system', subtype: 'task_notification', task_id, status: 'completed' })
  app.consume({ type: 'user', message: { content: 'clean up' } })
  app.consume(request)
  app.consume({
    type: 'assistant',
    message: { content: jobs.map(({ tool_use_id: id }) => ({ type: 'tool_use', name: id, id })) },
  })
  app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: jobs })
  app.consume({ ...receipt, result: '18/54' })
  expect(rows().map((r) => r.kind)).toEqual(['user', 'group', 'assistant'])
  expect(app.background.map((job) => job.category).sort()).toEqual(['commands', 'monitor'])
  finish('job-Bash')
  app.consume(request)
  app.consume({ type: 'assistant', message: { content: '84 complete' } })
  app.consume({ type: 'assistant', message: { content: 'results table' } })
  app.consume({ ...receipt, result: 'results table' })
  expect(app.background.map((job) => job.category)).toEqual(['monitor'])
  expect(rows().some((r) => r.kind === 'process')).toBe(false)
  finish('job-Monitor')
  app.consume(request)
  app.consume({ ...receipt, result: 'monitor ended' })
  expect(app.background).toEqual([])
  const final = rows()
  expect(final).toMatchObject([
    { kind: 'user' },
    { kind: 'process', rows: [{ kind: 'group' }, { text: '18/54' }] },
    { text: '84 complete' },
    { text: 'results table' },
    { text: 'monitor ended' },
  ])
  expect(new Feed().display(app.events, false)).toEqual(final)
})

it('detects a foreground command detaching in the same batch as the reply', async () => {
  const app = await chat()
  const { Feed } = await import('./fold/feed')
  app.consume({ type: 'user', message: { content: 'build' } })
  app.consume({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'call', name: 'Bash' }] },
  })
  app.consume({
    type: 'system',
    subtype: 'task_started',
    task_id: 'shell',
    tool_use_id: 'call',
    task_type: 'local_bash',
  })
  app.consume({
    type: 'user',
    tool_use_result: { backgroundTaskId: 'shell' },
    message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'Started' }] },
  })
  app.consume({ type: 'result', result: 'Building', duration_ms: 2000 })
  expect(app.background).toMatchObject([{ category: 'commands', target: 'shell' }])
  expect(new Feed().display(app.events, false).map((r) => r.kind)).toEqual([
    'user',
    'group',
    'assistant',
  ])
})

it('keeps queued follow-ups open but ignores foreground shell registrations after an answer', async () => {
  const app = await chat()
  const { Feed } = await import('./fold/feed')
  app.consume({ type: 'user', message: { content: 'start' } })
  app.consume({ type: 'system', subtype: 'task_started', task_id: 'command', task_type: 'local_bash' })
  app.consume({ type: 'result', result: 'queued', queued_turn_count: 1, duration_ms: 2000 })
  const feed = new Feed()
  expect(feed.display(app.events, false).map((row) => row.kind)).toEqual(['user', 'group', 'assistant'])
  app.consume({ type: 'result', result: 'done', queued_turn_count: 0, duration_ms: 1000 })
  expect(feed.display(app.events, false).map((row) => row.kind)).toEqual([
    'user',
    'process',
    'assistant',
  ])
})

it('holds system prompt changes through task completion and automatic follow-up turns', async () => {
  const app = await chat()
  const job = { task_id: 'job', task_type: 'local_bash', is_backgrounded: true }
  const result = { type: 'result', subtype: 'success', queued_turn_count: 0 }
  const request = { type: 'system', subtype: 'status', status: 'requesting' }
  app.consume(request)
  app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: [job] })
  app.consume(result)
  app.setSystemPrompts(['user/one.md', 'user/two.txt'])
  expect(app.promptDeferred).toBe(true)
  expect(app.canReloadPrompts).toBe(false)
  expect(app.canEnterNative).toBe(false)
  await app.native()
  expect(app.view).toBe('chat')
  app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  expect(app.promptDeferred).toBe(true)
  expect(app.canEnterNative).toBe(false)
  app.consume(request)
  app.consume({ ...result, queued_turn_count: 1 })
  expect(app.promptDeferred).toBe(true)
  app.consume(request)
  app.consume(result)
  expect(app.promptDeferred).toBe(false)
  expect(app.canReloadPrompts).toBe(true)
  expect(app.canEnterNative).toBe(true)
  app.setSystemPrompts([])
  expect(app.canReloadPrompts).toBe(false)
  expect(invoke).not.toHaveBeenCalled()
})

it('does not let child or replay frames start, retitle or finish the active turn', async () => {
  const app = await chat()
  const scopes = [
    { agent_id: 'worker' },
    { parent_tool_use_id: 'call' },
    { isSidechain: true },
    { isReplay: true },
  ]
  for (const scope of scopes) {
    app.consume({ type: 'stream_event', event: { type: 'message_start' }, ...scope })
    app.consume({ type: 'system', subtype: 'status', status: 'requesting', ...scope })
  }
  expect(app.busy).toBe(false)
  expect(app.progress.snapshot().started).toBe(0)
  app.consume({ type: 'system', subtype: 'status', status: 'requesting' })
  app.consume({ type: 'system', subtype: 'api_retry', attempt: 1, error_status: 429 })
  for (const scope of scopes) {
    app.consume({ type: 'system', subtype: 'session_title_changed', title: 'worker', ...scope })
    app.consume({ type: 'system', subtype: 'status', status: 'compacting', ...scope })
    app.consume({ type: 'stream_event', event: { type: 'content_block_delta' }, ...scope })
    app.consume({ type: 'result', subtype: 'success', ...scope })
    expect(app.title).toBe('')
    expect(app.busy).toBe(true)
    expect(app.activity).toBe('requesting')
    expect(app.retry).toContain('429')
  }
  app.consume({ type: 'result', subtype: 'success' })
  expect(app.busy).toBe(false)
  expect(app.retry).toBe('')
})

it('keeps a send pending across an overlapping background result until its own receipt', async () => {
  const app = await chat()
  app.draft = { text: 'continue', files: [] }
  await app.submit()
  const id = app.checkpoints[0].id
  const result = { type: 'result', subtype: 'success', queued_turn_count: 0 }
  app.consume({ type: 'command_lifecycle', command_uuid: id, state: 'queued' })
  app.consume({ type: 'assistant', message: { content: 'Task done.' } })
  app.consume({ ...result, result: 'Task done.' })
  expect(app.busy).toBe(true)
  expect(app.events.at(-1)).toMatchObject({ type: 'result', ccgContinues: true })
  const { Feed } = await import('./fold/feed')
  const rows = new Feed().display(app.events, app.busy)
  expect(rows.map((row) => row.kind)).toEqual(['user', 'assistant'])
  expect(rows.at(-1)).toMatchObject({ text: 'Task done.', pending: 'continuation' })
  app.beginEdit(id, 0)
  expect(app.editing).toBeNull()
  app.consume({ type: 'system', subtype: 'init', user_message_uuids: [id] })
  app.consume({ ...result, user_message_uuids: [id] })
  expect(app.busy).toBe(false)
  expect(invoke).toHaveBeenCalledTimes(1)
  app.beginEdit(id, 0)
  expect(app.editing?.id).toBe(id)
})

it('tracks each queued steer until Claude starts it, even across an earlier result', async () => {
  const app = await chat()
  const { Feed } = await import('./fold/feed')
  const feed = new Feed()
  const lifecycle = (command_uuid: string, state: string) => ({
    type: 'command_lifecycle',
    command_uuid,
    state,
  })
  await app.turn({ text: 'question', files: [] })
  app.consume({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'read', name: 'Read' }] },
  })
  for (const text of ['first steer', 'second steer']) {
    const sending = app.turn({ text, files: [] }, true)
    // A lifecycle frame may reach the webview before the send promise resolves.
    const { message } = vi.mocked(invoke).mock.calls.at(-1)![1] as { message: { uuid: string } }
    app.consume(lifecycle(message.uuid, 'queued'))
    await sending
  }
  const [initial, first, second] = app.checkpoints.map((c) => c.id)
  app.consume(lifecycle('unrelated', 'queued'))
  app.consume({ ...lifecycle(first, 'started'), agent_id: 'child' })
  app.consume({ ...lifecycle(first, 'started'), isReplay: true })
  expect(app.waitingSteers.map((e) => e.uuid)).toEqual([first, second])
  expect(app.inputEvents.slice(-2).map((e) => e.uuid)).toEqual([first, second])
  expect(app.events.some((e) => e.priority === 'next')).toBe(false)
  app.consume({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'run', name: 'Bash' }] },
  })
  app.consume({ type: 'assistant', message: { content: 'previous response' } })
  await vi.waitFor(() => expect(app.events.at(-1)?.message?.content).toBe('previous response'))
  expect(feed.display(app.events, app.busy)).toMatchObject([
    { kind: 'user' },
    { kind: 'group', actions: [{ name: 'Read' }, { name: 'Bash' }] },
    { kind: 'assistant', text: 'previous response' },
  ])
  const result = { type: 'result', subtype: 'success', queued_turn_count: 0, duration_ms: 1000 }
  app.consume({ ...result, user_message_uuids: [initial], result: 'previous response' })
  expect([...app.queuedInputs]).toEqual([first, second])
  expect(app.waitingSteers).toHaveLength(2)
  app.consume(lifecycle(first, 'started'))
  expect([...app.queuedInputs]).toEqual([second])
  expect(app.waitingSteers.map((e) => e.uuid)).toEqual([second])
  expect(app.events.at(-1)?.uuid).toBe(first)
  app.consume({ type: 'assistant', message: { content: 'first adjustment' } })
  app.consume({ ...result, user_message_uuids: [first, second], result: 'both handled' })
  expect(app.queuedInputs.size).toBe(0)
  expect(app.waitingSteers).toHaveLength(0)
  expect(app.events.slice(-3)).toMatchObject([
    { type: 'assistant' },
    { type: 'user', uuid: second },
    { type: 'result' },
  ])
  expect(app.busy).toBe(false)
  expect(feed.display(app.events, false).map((r) => r.kind)).toEqual([
    'user',
    'user',
    'user',
    'process',
    'assistant',
  ])
  expect(invoke).toHaveBeenCalledTimes(3)
})

it('places a steer only once if it starts before send resolves and releases pending input on disconnect', async () => {
  const app = await chat()
  await app.turn({ text: 'question', files: [] })
  const sending = app.turn({ text: 'first', files: [] }, true)
  const { message } = vi.mocked(invoke).mock.calls.at(-1)![1] as { message: { uuid: string } }
  for (const state of ['queued', 'started'])
    app.consume({ type: 'command_lifecycle', command_uuid: message.uuid, state })
  await sending
  expect(app.waitingSteers).toHaveLength(0)
  expect(app.events.filter((e) => e.uuid === message.uuid)).toHaveLength(1)
  await app.turn({ text: 'second', files: [] }, true)
  const id = app.checkpoints.at(-1)!.id
  app.consume({ type: 'command_lifecycle', command_uuid: id, state: 'queued' })
  app.consume({ type: 'ccg_exit', error: 'Offline' })
  expect(app.waitingSteers).toHaveLength(0)
  expect(app.queuedInputs.size).toBe(0)
  expect(app.events.slice(-2)).toMatchObject([{ type: 'user', uuid: id }, { type: 'ccg_exit' }])
  expect(app.canRetry).toBe(true)
  expect(app.draft.text).toBe('')
})

it('stops the active turn and cancels only waiting steers without draining them or replacing a draft', async () => {
  const app = await chat()
  app.meta = { capabilities: ['interrupt_cancel_queued_v1'] }
  await app.turn({ text: 'original', files: [] })
  const original = app.checkpoints[0].id
  const file = { name: 'readme.md', path: 'D:/readme.md' }
  await app.turn({ text: 'later', files: [file] }, true)
  await app.turn({ text: 'also later', files: [] }, true)
  const [, first, second] = app.checkpoints.map((c) => c.id)
  const state = (command_uuid: string, state: string) =>
    app.consume({ type: 'command_lifecycle', command_uuid, state })
  state(first, 'queued')
  state(second, 'queued')
  app.draft.text = 'new idea'
  vi.mocked(app.control).mockImplementationOnce(async () => {
    state(first, 'cancelled')
    return { cancelled: [first, second], still_queued: [] }
  })
  await app.interrupt()
  expect(app.control).toHaveBeenCalledWith({ subtype: 'interrupt', cancel_queued: true })
  app.consume({ type: 'result', is_error: true, user_message_uuids: [original] })
  state(original, 'cancelled')
  state(second, 'started')
  expect(app.queuedInputs.size).toBe(0)
  expect(app.waitingSteers).toEqual([])
  expect(app.busy || app.stopping || app.canRetry).toBe(false)
  expect(app.events.filter((event) => event.ccgInterrupted)).toHaveLength(1)
  expect(app.checkpoints.map((c) => c.id)).toEqual([original])
  expect(app.events.filter((e) => e.type === 'user').map((e) => e.uuid)).toEqual([original])
  expect(app.unsent).toEqual([
    { text: 'later', files: [file] },
    { text: 'also later', files: [] },
  ])
  expect(app.draft.text).toBe('new idea')
  await app.submit()
  app.consume({ type: 'result', subtype: 'success' })
  expect(app.busy).toBe(false)
  expect(app.queue).toHaveLength(0)
  expect(app.unsent).toHaveLength(2)
})

it('does not resurrect a cancelled input when its send promise settles late', async () => {
  const app = await chat()
  await app.turn({ text: 'first', files: [] })
  const sending = app.turn({ text: 'pending', files: [] }, true)
  const { message } = vi.mocked(invoke).mock.calls.at(-1)![1] as { message: { uuid: string } }
  app.consume({ type: 'command_lifecycle', command_uuid: message.uuid, state: 'cancelled' })
  await sending
  expect(app.inputEvents.map((e) => e.uuid)).not.toContain(message.uuid)
  expect(app.checkpoints).toHaveLength(1)
  expect(app.unsent[0].text).toBe('pending')
})

it('stops an older connection rather than letting a plain interrupt run its queue', async () => {
  const app = await chat()
  await app.turn({ text: 'first', files: [] })
  await app.turn({ text: 'pending', files: [] }, true)
  await app.interrupt()
  expect(app.control).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('stop_cli', { generation: 0 })
  expect(app.busy).toBe(false)
  expect(app.unsent[0].text).toBe('pending')
  expect(app.waitingSteers).toEqual([])
})

it.each([true, false])('keeps Insert now in the same live turn (prompt IDs: %s)', async (ids) => {
  const app = await chat()
  const { Feed, liveGroupFor } = await import('./fold/feed')
  const feed = new Feed()
  await app.turn({ text: 'question', files: [] })
  app.consume({
    type: 'assistant',
    message: {
      id: 'm',
      usage: { output_tokens: 35 },
      content: [{ type: 'tool_use', name: 'Read', id: 'read' }],
    },
  })
  for (const text of ['first', 'second']) await app.turn({ text, files: [] }, true)
  const [initial, first, second] = app.checkpoints.map((c) => c.id)
  const state = (command_uuid: string, state: string) =>
    app.consume({ type: 'command_lifecycle', command_uuid, state })
  state(first, 'queued')
  state(second, 'queued')
  const start = app.progress.snapshot()
  vi.mocked(app.control).mockResolvedValueOnce({ send_now: 'stopped', still_queued: [first, second] })
  await app.insertSteer(second)
  await app.insertSteer(first)
  expect(app.control).toHaveBeenCalledTimes(1)
  expect(app.stopping).toBe(false)
  app.consume({
    type: 'user',
    message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] },
  })
  app.consume({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    usage: { output_tokens: 0 },
    ...(ids && { user_message_uuids: [initial] }),
  })
  expect(app.busy).toBe(true)
  expect(app.waitingSteers).toHaveLength(2)
  expect(app.progress.snapshot()).toMatchObject({ started: start.started, tokens: 35 })
  state(initial, 'cancelled')
  state(first, 'started')
  state(second, 'started')
  const rows = feed.display(app.events, app.busy)
  expect(rows).toMatchObject([
    { kind: 'user', text: 'question' },
    { kind: 'group', ended: true },
    { kind: 'user', steer: true, text: 'first' },
    { kind: 'user', steer: true, text: 'second' },
  ])
  expect(liveGroupFor(rows, app.busy)).toBeUndefined()
  expect(app.notice).toBe('')
  expect(app.unsent).toHaveLength(0)
  app.consume({
    type: 'result',
    subtype: 'success',
    result: 'done',
    user_message_uuids: [first, second],
  })
  expect(app.busy).toBe(false)
  expect(feed.update(app.events).at(-1)).toMatchObject({ kind: 'assistant', text: 'done' })
})

it('ignores late insert clicks and a lost race with the CLI starting a queued input', async () => {
  const app = await chat()
  await app.turn({ text: 'first', files: [] })
  await app.turn({ text: 'pending', files: [] }, true)
  const id = app.checkpoints.at(-1)!.id
  vi.mocked(app.control).mockResolvedValueOnce({ send_now: 'nothing_waiting' })
  await app.insertSteer(id)
  expect(app.stopping).toBe(false)
  app.consume({ type: 'command_lifecycle', command_uuid: id, state: 'started' })
  await app.insertSteer(id)
  expect(app.control).toHaveBeenCalledTimes(1)
  expect(app.busy).toBe(true)
})

it('recognizes autonomous work before the first stream frame and inserts a steer on request', async () => {
  const app = await chat()
  const request = { type: 'system', subtype: 'status', status: 'requesting' }
  app.consume({ ...request, parent_tool_use_id: 'child' })
  expect(app.busy).toBe(false)
  app.consume(request)
  expect(app.busy).toBe(true)
  app.draft = { text: 'continue', files: [] }
  await app.submit()
  const id = app.checkpoints[0].id
  expect(app.inputEvents.at(-1)).toMatchObject({ uuid: id, priority: 'next' })
  await app.insertSteer(id)
  expect(app.control).toHaveBeenCalledWith({ subtype: 'interrupt', send_now: true, message_uuid: id })
  app.consume({ type: 'result', subtype: 'error_during_execution', queued_turn_count: 0 })
  expect([app.busy, app.stopping, app.draft.text]).toEqual([true, false, ''])
  expect(app.events.some((e) => e.ccgInterrupted)).toBe(false)
  app.consume({ type: 'result', is_error: true, user_message_uuid: id })
  expect([app.busy, app.draft.text, app.canRetry]).toEqual([false, '', true])
})

it.each(['task_updated', 'task_notification', 'background_tasks_changed'])(
  'waits for Claude to finish after %s, without notifying with an earlier answer',
  async (subtype) => {
    vi.mocked(isTauri).mockReturnValue(true)
    const app = await chat()
    app.setNotifications(true)
    vi.mocked(invoke).mockResolvedValue(false)
    const notices = () => vi.mocked(invoke).mock.calls.filter(([key]) => key === 'notify_session')
    const job = { task_id: 'job', task_type: 'local_bash', is_backgrounded: true }
    const result = { type: 'result', subtype: 'success', queued_turn_count: 0 }
    const request = { type: 'system', subtype: 'status', status: 'requesting' }
    app.consume(request)
    app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: [job] })
    app.consume({ ...result, result: 'Started work.' })
    expect(app.running).toBe(true)
    if (subtype === 'task_updated')
      app.consume({ type: 'system', subtype, ...job, patch: { status: 'completed' } })
    if (subtype !== 'background_tasks_changed')
      app.consume({ type: 'system', subtype: 'task_notification', ...job, status: 'completed' })
    app.consume({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    // Allow foreground IPC to resolve before the next turn is announced.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(app.running).toBe(false)
    expect(notices()).toEqual([])
    expect(app.notice).toBe('')
    app.consume(request)
    app.consume({ ...result, result: 'Checking.', queued_turn_count: 1 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(notices()).toEqual([])
    app.consume(request)
    app.consume({ ...result, origin: { kind: 'task-notification' }, result: 'Final answer.' })
    await vi.waitFor(() => expect(notices()).toHaveLength(1))
    expect(notices()[0][1]).toMatchObject({ icon: 'done', body: 'Final answer.' })
  },
)

it('cancels a pending completion on automatic wake-up without silencing approvals', async () => {
  vi.mocked(isTauri).mockReturnValue(true)
  const app = await chat()
  app.setNotifications(true)
  vi.mocked(invoke).mockResolvedValue(false)
  const request = { type: 'system', subtype: 'status', status: 'requesting' }
  app.consume(request)
  app.consume({ type: 'result', subtype: 'success', result: 'Previous reply.' })
  app.consume({ type: 'stream_event', event: { type: 'message_start' } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(app.notice).toBe('')
  expect(vi.mocked(invoke).mock.calls.some(([key]) => key === 'notify_session')).toBe(false)
  app.consume({ type: 'control_request', request: { subtype: 'can_use_tool', tool_name: 'Write' } })
  await vi.waitFor(() => expect(app.notice).toBe('action'))
  expect(vi.mocked(invoke).mock.calls.filter(([key]) => key === 'notify_session')).toHaveLength(1)
})

it('leaves approvals and the local queue alone when a receipt belongs to a different turn', async () => {
  const app = await chat()
  await app.turn({ text: 'first', files: [] })
  app.draft = { text: 'later', files: [] }
  await app.submit(true)
  app.consume({ type: 'control_request', request: { subtype: 'can_use_tool' } })
  app.consume({ type: 'result', user_message_uuid: 'other' })
  expect(app.approvals).toHaveLength(1)
  expect(app.queue).toHaveLength(1)
  expect(invoke).toHaveBeenCalledTimes(1)
  app.consume({ type: 'result', user_message_uuid: app.checkpoints[0].id })
  expect(app.queue).toHaveLength(0)
  expect(invoke).toHaveBeenCalledTimes(2)
  app.consume({ type: 'result', subtype: 'success' })
  expect(app.busy).toBe(false)
})

const session = { id: 'chat', cwd: 'D:/project', title: 'Example', updated: 12 }

it('continues an interrupted turn once without creating a prompt, checkpoint or draft', async () => {
  const app = await chat()
  expect(app.canContinue).toBe(false)
  await app.turn({ text: 'Run the checks', files: [] })
  app.consume({ type: 'assistant', message: { content: [{ type: 'text', text: 'Partial reply' }] } })
  expect(app.canContinue).toBe(false)
  await app.interrupt()
  expect(app.canContinue).toBe(false)
  app.consume({ type: 'result', is_error: true, user_message_uuid: app.checkpoints[0].id })
  expect(app.canContinue).toBe(true)
  const originalEvents = app.events.slice()
  const originalCheckpoints = app.checkpoints.slice()
  app.draft.text = 'Another prompt'
  expect(app.canContinue).toBe(false)
  await app.continueTurn()
  app.draft = { text: '', files: [{ name: 'notes.md', path: 'D:/notes.md' }] }
  expect(app.canContinue).toBe(false)
  app.draft.files = []
  await Promise.all([app.continueTurn(), app.continueTurn()])
  const sent = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'send_cli')
  expect(sent).toHaveLength(2)
  expect(sent[1][1]).toMatchObject({
    message: { type: 'user', isSynthetic: true, shouldQuery: true, session_id: 'chat' },
  })
  expect(app.events).toEqual(originalEvents)
  expect(app.checkpoints).toEqual(originalCheckpoints)
  expect(app.draft).toEqual({ text: '', files: [] })
  expect(app.busy).toBe(true)
  expect(app.canContinue).toBe(false)
  app.consume({ type: 'result', result: 'Everything passed.', subtype: 'success' })
  expect(app.busy).toBe(false)
  expect(app.canContinue).toBe(false)
})

it('preserves the send intent until the CLI is ready and discards a cancelled continuation', async () => {
  vi.mocked(isTauri).mockReturnValue(true)
  const app = await chat()
  app.status = 'off'
  app.events = [{ type: 'ccg_notice', text: 'Interrupted', ccgInterrupted: true }]
  app.checkpoints = [{ id: 'original', title: 'Read it' }]
  const deliveries = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'send_cli')
  const ready = { type: 'control_response', response: { request_id: 'ccg-init', subtype: 'success' } }

  await app.continueTurn()
  expect(app.connectingSend?.kind).toBe('continue')
  expect(app.canContinue).toBe(false)
  await app.interrupt()
  expect(app.connectingSend).toBeUndefined()
  expect(deliveries()).toHaveLength(0)

  await app.continueTurn()
  await app.continueTurn()
  expect(deliveries()).toHaveLength(0)
  app.consume(ready)
  expect(app.connectingSend).toBeUndefined()
  expect(app.busy).toBe(true)
  expect(deliveries()).toHaveLength(1)
  expect(deliveries()[0][1]).toMatchObject({ message: { isSynthetic: true, shouldQuery: true } })
  expect(app.checkpoints).toHaveLength(1)
  await app.disconnect()

  app.draft.text = 'Fresh request'
  await app.submit()
  expect(app.connectingSend?.kind).toBe('prompt')
  app.consume({ ...ready, response: { ...ready.response, subtype: 'error', error: 'failed to start' } })
  expect(app.connectingSend).toBeUndefined()
  expect(app.error).toContain('failed to start')
  expect(app.draft.text).toBe('Fresh request')
  expect(deliveries()).toHaveLength(1)
})

it('keeps a failed hidden continuation out of draft recovery and never rewinds the original prompt', async () => {
  const app = await chat()
  const { ui } = await import('./session.svelte')
  vi.mocked(invoke).mockResolvedValueOnce([
    { type: 'user', uuid: 'request', message: { content: 'Check my report' } },
    { type: 'user', message: { content: '[Request interrupted by user]' } },
    {
      type: 'user',
      uuid: 'resume',
      isMeta: true,
      message: {
        content: '[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\nContinue from where you left off.',
      },
    },
    { type: 'assistant', isApiErrorMessage: true, message: { content: 'Bad Gateway' } },
  ])
  await app.enter(session.cwd, { ...session, id: 'resume-failed' })
  const reopened = ui.app
  reopened.status = 'ready'
  expect(reopened.canRetry).toBe(false)
  expect(reopened.canContinue).toBe(true)
  vi.mocked(invoke).mockRejectedValueOnce(new Error('disconnected'))
  await reopened.continueTurn()
  expect(reopened.canContinue).toBe(true)
  expect(reopened.draft.text).toBe('')
  expect(reopened.checkpoints).toHaveLength(1)
  expect(reopened.busy).toBe(false)
})

it('retries the last saved API failure without inserting it into the reopened draft', async () => {
  const app = await chat()
  const { ui } = await import('./session.svelte')
  const saved = { ...session, id: 'failed-chat' }
  const message = { role: 'user', content: 'Check my report' }
  vi.mocked(invoke).mockResolvedValueOnce([
    { type: 'user', uuid: 'previous', message },
    {
      type: 'assistant',
      isApiErrorMessage: true,
      apiErrorStatus: 502,
      message: { content: 'Bad Gateway' },
    },
  ])
  await app.enter(saved.cwd, saved)
  const reopened = ui.app
  expect(reopened.canRetry).toBe(true)
  expect(reopened.canContinue).toBe(false)
  expect(reopened.draft.text).toBe('')
  reopened.status = 'ready'
  reopened.draft.text = 'Another message'
  const control = vi.spyOn(reopened, 'control').mockResolvedValue({ rewound: true })
  await reopened.retryFailed()
  expect(control).toHaveBeenCalledWith({
    subtype: 'rewind_conversation',
    target_message_uuid: 'previous',
  })
  expect(reopened.events).toMatchObject([
    { type: 'user', message: { content: [{ type: 'text', text: message.content }] } },
  ])
  expect(reopened.draft.text).toBe('Another message')
})

it('keeps the failure and new draft if sending the retry fails after a successful rewind', async () => {
  const app = await chat()
  await app.turn({ text: 'Original', files: [] })
  app.consume({ type: 'result', is_error: true, result: 'API Error: 429' })
  app.draft.text = 'Unrelated draft'
  const original = app.events
  const rewind = vi.mocked(app.control).mockClear().mockResolvedValue({ rewound: true })
  vi.mocked(invoke).mockRejectedValueOnce('Pipe closed')
  await app.retryFailed()
  expect(app.events).toBe(original)
  expect(app.canRetry).toBe(true)
  expect(app.queue).toHaveLength(0)
  expect(app.draft.text).toBe('Unrelated draft')
  app.status = 'ready'
  await app.retryFailed()
  expect(rewind).toHaveBeenCalledTimes(1)
  expect(app.events).toMatchObject([{ type: 'user', message: original[0].message }])
  expect(app.draft.text).toBe('Unrelated draft')
})

it('keeps the first message title and skips the extra title request when disabled', async () => {
  const app = await chat()
  const { autoTitle } = await import('./appPreferences.svelte')
  autoTitle.value = false
  app.id = ''
  await app.turn({ text: 'First line\nSecond line', files: [] })
  expect(app.title).toBe('First line')
  autoTitle.value = true
  app.consume({ type: 'system', subtype: 'init', session_id: session.id })
  expect(app.control).not.toHaveBeenCalledWith(
    expect.objectContaining({ subtype: 'generate_session_title' }),
  )
  app.consume({ type: 'system', subtype: 'session_title_changed', title: 'Manual title' })
  expect(app.title).toBe('Manual title')
})

it('drops a title that was still being generated when the option was turned off', async () => {
  const app = await chat()
  const { autoTitle } = await import('./appPreferences.svelte')
  app.id = ''
  await app.turn({ text: 'Keep this', files: [] })
  vi.mocked(app.control).mockResolvedValueOnce({ title: 'Too late' })
  app.consume({ type: 'system', subtype: 'init', session_id: session.id })
  autoTitle.value = false
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(app.title).toBe('Keep this')
  expect(app.control).toHaveBeenCalledTimes(1)
  expect(invoke).not.toHaveBeenCalledWith('assigned_title', expect.anything())
})

it.each(['side', 'subtask', 'error'])('sends the %s icon with the owning session', async (icon) => {
  vi.mocked(isTauri).mockReturnValue(true)
  const app = await chat()
  app.setNotificationPreview(true)
  vi.mocked(invoke).mockResolvedValue(false)
  if (icon === 'side') {
    app.caps = { capabilities: ['side_question_message_v1'] }
    vi.mocked(app.control).mockResolvedValueOnce({ response: 'Side reply' })
    app.askSide('Check the figures')
  } else {
    app.draft.text = '/subtask Check the figures'
    await app.submit()
    const [task] = app.subtasks.values()
    if (icon === 'error') task.consume({ type: 'ccg_exit', error: 'private cause' })
    else task.consume({ type: 'result', subtype: 'success', result: 'Child reply' })
  }
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      'notify_session',
      expect.objectContaining({ key: String(app.key), icon }),
    ),
  )
})

it('sends a silent status-only notification without suppressing unread state or session routing', async () => {
  vi.mocked(isTauri).mockReturnValue(true)
  const app = await chat()
  const { notificationSound } = await import('./appPreferences.svelte')
  app.setNotificationPreview(false)
  notificationSound.value = false
  app.title = 'Private topic'
  vi.mocked(invoke).mockResolvedValue(false)
  app.consume({ type: 'system', subtype: 'status', status: 'requesting' })
  app.consume({ type: 'result', subtype: 'success', result: 'Private answer' })
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('notify_session', {
      key: String(app.key),
      sound: false,
      icon: 'done',
      title: 'Session complete',
      body: 'Open the session for details.',
    }),
  )
  expect(app.notice).toBe('done')
})

it('keeps the first image name local through CLI initialization, reopen and deletion', async () => {
  const app = await chat()
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key),
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  })
  app.id = ''
  const file = { path: 'D:/private/原 图.png', name: '原 图.png', data: 'data:image/png;base64,AQID' }
  await app.turn({ text: '查看[Image #1]', files: [file] })
  const { message } = vi.mocked(invoke).mock.calls[0][1] as { message: any }
  expect(JSON.stringify(message)).not.toMatch(/private|原 图|ccgImageNames/)
  expect(app.title).toContain(file.name)
  expect(app.checkpoints[0].title).toContain(file.name)
  const { Feed } = await import('./fold/feed')
  expect(new Feed().update(app.events)[0]).toMatchObject({
    imageNames: [file.name],
    imagePaths: [file.path],
  })
  expect(JSON.stringify(app.events)).not.toContain(file.path)
  expect(store.size).toBe(0)
  app.consume({ type: 'system', subtype: 'init', session_id: session.id })
  expect(app.control).toHaveBeenCalledWith({
    subtype: 'generate_session_title',
    description: expect.stringContaining('image-1'),
  })
  expect(JSON.stringify(vi.mocked(app.control).mock.calls)).not.toContain(file.name)
  app.consume({ type: 'result', user_message_uuid: message.uuid })
  app.beginEdit(message.uuid, 0)
  expect(app.draft.files[0]).toMatchObject(file)
  app.cancelEdit()
  expect([...store.values()].join('')).not.toContain(file.path)
  const { ui } = await import('./session.svelte')
  await app.enter(session.cwd)
  vi.mocked(invoke).mockResolvedValueOnce([{ ...message, sessionId: session.id }])
  await ui.app.enter(session.cwd, session)
  const reopened = ui.app
  expect(reopened.checkpoints[0].title).toContain(file.name)
  reopened.beginEdit(message.uuid, 0)
  expect(reopened.draft.files[0]).toMatchObject({ originalName: file.name, data: file.data })
  expect(reopened.draft.files[0].path).toBeUndefined()
  reopened.cancelEdit()
  vi.mocked(invoke).mockResolvedValueOnce([session])
  await reopened.refresh()
  vi.mocked(confirm).mockResolvedValueOnce(true)
  await reopened.deleteSession(session)
  expect([...store.values()].join('')).not.toContain(file.name)
})

it('checks again after confirmation if a background turn starts in the meantime', async () => {
  const app = await chat()
  vi.mocked(invoke).mockResolvedValueOnce([session])
  await app.refresh()
  expect(app.canRemoveSession(session.id)).toBe(true)
  vi.mocked(confirm).mockImplementationOnce(async () => {
    app.consume({ type: 'system', subtype: 'status', status: 'requesting' })
    return true
  })
  await app.deleteSession(session)
  expect(app.busy).toBe(true)
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(app.allSessions).toEqual([session])
})

it('ignores a stale history scan and opens a clean chat after recycling the active conversation', async () => {
  const app = await chat()
  vi.stubGlobal('innerWidth', 720)
  app.historyOpen = true
  app.folderTab = true
  app.model = 'opus'
  app.effort = 'max'
  const disconnect = vi.spyOn(app, 'disconnect')
  const { ui } = await import('./session.svelte')
  const { setArchived, setPinned, archivedSessions, pinnedSessions } =
    await import('./historyPreferences')
  vi.mocked(invoke).mockResolvedValueOnce([session])
  await app.refresh()
  setPinned(session.id, true)
  setArchived(session.id, true)
  app.draft.text = 'unsent'
  expect(app.canRemoveSession(session.id)).toBe(false)
  app.draft.text = ''
  let finish!: (rows: (typeof session)[]) => void
  const old = new Promise<(typeof session)[]>((resolve) => (finish = resolve))
  vi.mocked(invoke).mockReturnValueOnce(old)
  const refresh = app.refresh()
  vi.mocked(confirm).mockResolvedValueOnce(true)
  await app.deleteSession(session)
  finish([session])
  await refresh
  expect(invoke).toHaveBeenCalledWith('recycle_session', { id: 'chat', cwd: session.cwd })
  expect(ui.app.id).toBe('')
  expect(ui.app.cwd).toBe(session.cwd)
  expect(ui.app.historyOpen).toBe(true)
  expect(ui.app.folderTab).toBe(true)
  expect(ui.app.model).toBe('opus')
  expect(ui.app.effort).toBe('max')
  expect(ui.tabs).toEqual([ui.app])
  expect(disconnect).toHaveBeenCalledTimes(1)
  expect(ui.app.historyLoading).toBe(false)
  expect(ui.app.sessions).toEqual([])
  expect(archivedSessions.has(session.id)).toBe(false)
  expect(pinnedSessions.has(session.id)).toBe(false)
})

it('restores an archived chat only after a successful send', async () => {
  const app = await chat()
  const { setArchived, archivedSessions } = await import('./historyPreferences')
  setArchived(session.id, true)
  vi.mocked(invoke).mockRejectedValueOnce(new Error('not delivered'))
  await app.turn({ text: 'continue', files: [] })
  expect(app.draft.text).toBe('continue')
  expect(archivedSessions.has(session.id)).toBe(true)
  app.status = 'ready'
  await app.submit()
  expect(archivedSessions.has(session.id)).toBe(false)
})

it('aborts project removal if the confirmed set changes, including same-count replacements', async () => {
  const app = await chat()
  const old = { ...session, id: 'old' }
  const replacement = { ...session, id: 'replacement' }
  vi.mocked(invoke).mockResolvedValueOnce([session, old])
  await app.refresh()
  vi.mocked(confirm).mockImplementationOnce(async () => {
    vi.mocked(invoke).mockResolvedValueOnce([session, replacement])
    await app.refresh()
    return true
  })
  await app.deleteProject(session.cwd)
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(['list_sessions', 'list_sessions'])
  expect(app.allSessions.map((s) => s.id)).toEqual(['chat', 'replacement'])
  expect(app.status).toBe('ready')
})

it('reconciles the recycle bin result if Windows cancels part way through a project', async () => {
  const app = await chat()
  const { ui } = await import('./session.svelte')
  const { setPinned, pinnedSessions } = await import('./historyPreferences')
  const remaining = { ...session, id: 'kept' }
  const child = { ...session, cwd: session.cwd + '/sub', id: 'child' }
  vi.mocked(invoke).mockResolvedValueOnce([session, remaining, child])
  await app.refresh()
  setPinned(remaining.id, true)
  setPinned(session.id, true)
  vi.mocked(confirm).mockResolvedValueOnce(true)
  vi.mocked(invoke).mockImplementation(async (key) => {
    if (key === 'recycle_project') throw new Error('Recycle cancelled')
    if (key === 'list_sessions') return [remaining, child]
  })
  await app.deleteProject(session.cwd)
  expect(invoke).toHaveBeenCalledWith('recycle_project', { cwd: session.cwd, ids: ['chat', 'kept'] })
  expect(ui.app.view).toBe('history')
  expect(ui.app.allSessions.map((s) => s.id)).toEqual(['kept', 'child'])
  expect(pinnedSessions.has('kept')).toBe(true)
  expect(pinnedSessions.has('chat')).toBe(false)
  expect(ui.app.error).toContain('Recycle cancelled')
})
