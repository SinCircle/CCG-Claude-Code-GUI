import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { PluginLibrary, pluginLibraryFor, pluginRow, releasePluginLibrary } from './pluginLibrary.svelte'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const request = vi.mocked(invoke)
const mod = { id: 'example@lab', scope: 'local', enabled: true, isMod: true } as const

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('does not offer uninstall for built-ins, folder plugins or managed installations', () => {
  expect(pluginRow(mod)).toMatchObject({
    editable: true,
    removable: true,
    market: 'lab',
    name: 'example',
  })
  expect(pluginRow(mod).search).toContain('mod')
  expect(pluginRow({ ...mod, id: 'x@builtin' })).toMatchObject({ editable: true, removable: false })
  expect(pluginRow({ ...mod, id: 'x@skills-dir' }).removable).toBe(false)
  expect(pluginRow({ ...mod, scope: 'managed' })).toMatchObject({ editable: false, removable: false })
  expect(pluginRow({ ...mod, scope: 'project' }).key).not.toBe(pluginRow(mod).key)
})

it('ignores late marketplace results after switching tabs and lazily caches discovery', async () => {
  const store = new PluginLibrary('D:/My Project')
  let release!: (value: unknown[]) => void
  request
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    .mockResolvedValueOnce([mod])
    .mockResolvedValueOnce([])
  const first = store.load('markets')
  await store.load('list')
  release([{ name: 'old' }])
  await first
  expect(store.markets).toEqual([])
  expect(store.plugins[0].id).toBe(mod.id)
  expect(request).toHaveBeenCalledWith('plugin_request', {
    cwd: store.cwd,
    request: { action: 'list' },
  })
  request.mockResolvedValueOnce([{ id: 'a@lab' }, { id: 'a@lab' }, { id: 'b@lab' }])
  await store.load('catalog')
  expect(store.plugins).toHaveLength(2)
  request.mockResolvedValueOnce({ current: false })
  await store.change({ action: 'install', target: 'a@lab', scope: 'local' })
  await store.load('catalog')
  expect(store.plugins.map((row) => row.id)).toEqual(['b@lab'])
  expect(request).toHaveBeenCalledTimes(5)
})

it('keeps the rows in place, re-reads CLI state and serializes scoped mutations', async () => {
  const store = new PluginLibrary('D:/project')
  request.mockResolvedValueOnce([mod]).mockResolvedValueOnce([])
  await store.load()
  const op = { action: 'disable', target: mod.id, scope: 'local' } as const
  let resolve!: (r: unknown) => void
  request
    .mockResolvedValueOnce({ current: false })
    .mockReturnValueOnce(new Promise((r) => (resolve = r)))
  const pending = store.change(op)
  await vi.waitFor(() => expect(store.loading).toBe(true))
  expect(store.changing).toEqual(op)
  expect(store.plugins[0].enabled).toBe(true)
  expect(await store.change(op)).toBeUndefined()
  resolve([{ ...mod, enabled: false }])
  await pending
  expect(store.plugins[0].enabled).toBe(false)
  expect(store.changing).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(4)
  request.mockRejectedValueOnce('command_required')
  await store.change({ ...op, action: 'enable' })
  expect(store.plugins[0].enabled).toBe(false)
  expect(store.problem).toBe('command_required')
})

it('shows the scoped preview while waiting, then keeps the confirmed rows even if a preview arrives late', async () => {
  const store = new PluginLibrary('D:/project')
  let finish!: (rows: unknown[]) => void
  request
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    .mockResolvedValueOnce([{ id: mod.id, scope: mod.scope }])
  const pending = store.load()
  await vi.waitFor(() => expect(store.preview).toBe(true))
  expect(store.plugins[0].editable).toBe(false)
  expect(await store.change({ action: 'disable', target: mod.id, scope: mod.scope })).toBeUndefined()
  finish([mod])
  await pending
  expect(store.preview).toBe(false)
  expect(store.plugins[0].editable).toBe(true)
  const next = new PluginLibrary('D:/other')
  request.mockResolvedValueOnce([mod]).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await next.load()
  finish([{ id: 'late@lab' }])
  await Promise.resolve()
  expect(next.plugins[0].id).toBe(mod.id)
  expect(next.preview).toBe(false)
})

it('coalesces in-flight lists and reuses a fresh page only within the same workspace', async () => {
  vi.useFakeTimers()
  const cwd = 'D:/one'
  const store = pluginLibraryFor(cwd)
  let finish!: (rows: unknown[]) => void
  let count = 0
  request.mockImplementation(async (_cmd, args) => {
    if ((args as { request: { action: string } }).request.action === 'list') {
      count++
      return new Promise((resolve) => {
        finish = resolve
      })
    }
    return []
  })
  const first = store.load()
  await store.load('markets')
  const second = pluginLibraryFor(cwd).load('list')
  finish([mod])
  await Promise.all([first, second])
  await pluginLibraryFor(cwd).load()
  expect(store.plugins[0].id).toBe(mod.id)
  expect(count).toBe(1)
  vi.advanceTimersByTime(31_000)
  const expired = store.load()
  finish([{ ...mod, enabled: false }])
  await expired
  expect(store.plugins[0].enabled).toBe(false)
  expect(count).toBe(2)
  releasePluginLibrary(store)
  vi.advanceTimersByTime(31_000)
  expect(pluginLibraryFor(cwd)).not.toBe(store)
  expect(pluginLibraryFor('D:/two').plugins).toHaveLength(0)
})

it('does not carry stale upgrade suggestions through a failed refresh or cache a failure', async () => {
  const store = new PluginLibrary('D:/project')
  request
    .mockResolvedValueOnce([{ ...mod, updateVersion: '1.0.1' }])
    .mockRejectedValueOnce('preview unavailable')
  await store.load()
  expect(store.plugins[0].updateVersion).toBe('1.0.1')
  request.mockRejectedValueOnce('offline')
  await store.load('list', true)
  expect(store.plugins[0].updateVersion).toBeUndefined()
  expect(store.problem).toBe('offline')
  request.mockResolvedValueOnce([mod])
  await store.load()
  expect(store.problem).toBe('')
  expect(request).toHaveBeenCalledTimes(4)
})
