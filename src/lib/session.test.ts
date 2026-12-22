import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { confirm } from '@tauri-apps/plugin-dialog'

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: vi.fn(), open: vi.fn() }))
vi.mock('./fold/Timeline.svelte', () => ({ default: null }))

async function chat() {
  vi.mocked(invoke).mockResolvedValue(undefined)
  vi.stubGlobal('window', { setTimeout })
  vi.stubGlobal('innerWidth', 1200)
  vi.stubGlobal('localStorage', { getItem: () => '', setItem: vi.fn() })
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
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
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

it('never retries a rejected folder as a file or application', async () => {
  const app = await chat()
  vi.mocked(invoke).mockRejectedValueOnce('invalid_path')
  await app.openDocument('scripts/run.cmd/')
  expect(invoke).toHaveBeenCalledExactlyOnceWith('open_directory', {
    cwd: app.cwd,
    path: 'scripts/run.cmd/',
  })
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
  expect(app.events.at(-1)).toMatchObject({ type: 'result', ccgMoreSteers: true })
  const { Feed } = await import('./fold/feed')
  const rows = new Feed().display(app.events, app.busy)
  expect(rows.map((row) => row.kind)).toEqual(['user', 'assistant'])
  expect(rows.at(-1)).toMatchObject({ text: 'Task done.', completion: { more: true } })
  app.beginEdit(id, 0)
  expect(app.editing).toBeNull()
  app.consume({ type: 'system', subtype: 'init', user_message_uuids: [id] })
  app.consume({ ...result, user_message_uuids: [id] })
  expect(app.busy).toBe(false)
  expect(invoke).toHaveBeenCalledTimes(1)
  app.beginEdit(id, 0)
  expect(app.editing?.id).toBe(id)
})

it('recognizes autonomous work before the first stream frame and keeps a queued steer on interrupt', async () => {
  const app = await chat()
  const request = { type: 'system', subtype: 'status', status: 'requesting' }
  app.consume({ ...request, parent_tool_use_id: 'child' })
  expect(app.busy).toBe(false)
  app.consume(request)
  expect(app.busy).toBe(true)
  app.draft = { text: 'continue', files: [] }
  await app.submit()
  const id = app.checkpoints[0].id
  expect(app.events.at(-1)).toMatchObject({ uuid: id, priority: 'next' })
  await app.interrupt()
  app.consume({ type: 'result', subtype: 'error_during_execution', queued_turn_count: 0 })
  expect([app.busy, app.stopping, app.draft.text]).toEqual([true, false, ''])
  app.consume({ type: 'result', is_error: true, user_message_uuid: id })
  expect([app.busy, app.draft.text]).toEqual([false, 'continue'])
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
  expect(new Feed().update(app.events)[0]).toMatchObject({ imageNames: [file.name] })
  expect(store.size).toBe(0)
  app.consume({ type: 'system', subtype: 'init', session_id: session.id })
  expect(app.control).toHaveBeenCalledWith({
    subtype: 'generate_session_title',
    description: expect.stringContaining('image-1'),
  })
  expect(JSON.stringify(vi.mocked(app.control).mock.calls)).not.toContain(file.name)
  app.consume({ type: 'result', user_message_uuid: message.uuid })
  const { ui } = await import('./session.svelte')
  await app.enter(session.cwd)
  vi.mocked(invoke).mockResolvedValueOnce([{ ...message, sessionId: session.id }])
  await ui.app.enter(session.cwd, session)
  const reopened = ui.app
  expect(reopened.checkpoints[0].title).toContain(file.name)
  reopened.beginEdit(message.uuid, 0)
  expect(reopened.draft.files[0]).toMatchObject({ originalName: file.name, data: file.data })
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
