import { afterEach, expect, it, vi } from 'vitest'
import { Channel } from '@tauri-apps/api/core'
import { cachedRelease, releaseFor, saveRelease } from './kernelCheck'

const info = { path: 'C:/Tools/claude.exe', version: '2.1.9 (Claude Code)', channel: 'latest' } as const

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.doUnmock('@tauri-apps/api/core')
})

it('compares numeric version components and rejects invalid version pointers', () => {
  expect(releaseFor(info, '2.1.10')?.available).toBe(true)
  expect(releaseFor(info, '2.1.9')?.available).toBe(false)
  expect(releaseFor(info, '2.0.99')?.available).toBe(false)
  for (const latest of ['', '2.1', '2.1.9-beta', '2.01.10', '2.1.1/path', '<html>']) {
    expect(releaseFor(info, latest)).toBeUndefined()
  }
})

it('expires after exactly ten minutes and isolates installation, version and channel', () => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key),
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  })
  const now = Date.now()
  const release = releaseFor(info, '2.1.10', now)
  saveRelease(info, release)
  expect(cachedRelease(info, now + 599_999)).toEqual(release)
  expect(cachedRelease({ ...info, version: '2.1.9' }, now)).toEqual(release)
  expect(cachedRelease(info, now + 600_000)).toBeUndefined()
  expect(cachedRelease(info, now - 1)).toBeUndefined()
  expect(cachedRelease({ ...info, version: '2.1.10' }, now)).toBeUndefined()
  expect(cachedRelease({ ...info, path: 'D:/CLI/claude.exe' }, now)).toBeUndefined()
  expect(cachedRelease({ ...info, channel: 'stable' }, now)).toBeUndefined()
  saveRelease(info)
  expect(cachedRelease(info, now)).toBeUndefined()
})

it('ignores unreadable and corrupt storage', () => {
  vi.stubGlobal('localStorage', { getItem: () => '{broken' })
  expect(cachedRelease(info)).toBeUndefined()
  expect(() => saveRelease(info, releaseFor(info, '2.1.9'))).not.toThrow()
})

async function fixture() {
  let saved: string | undefined
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    setTimeout,
    clearTimeout,
    __TAURI_INTERNALS__: { transformCallback: vi.fn() },
  })
  vi.stubGlobal('localStorage', {
    getItem: () => saved,
    setItem: (_: string, value: string) => {
      saved = value
    },
    removeItem: () => {
      saved = undefined
    },
  })
  const invoke = vi.fn()
  vi.doMock('@tauri-apps/api/core', () => ({ invoke, Channel }))
  const { kernel } = await import('./kernel.svelte')
  return { kernel, invoke }
}

it('only installs on explicit request after a missing launcher, with a single retryable operation', async () => {
  const { kernel, invoke } = await fixture()
  invoke.mockRejectedValueOnce('missing').mockRejectedValueOnce('missing')
  await kernel.refresh('cached')
  expect(kernel.missing).toBe(true)
  await kernel.update()
  expect(invoke.mock.calls).toEqual([['cli_info'], ['cli_info']])
  invoke.mockRejectedValueOnce('integrity')
  await kernel.update(true)
  expect(kernel.result).toBe('integrity')
  expect(kernel.progress).toBeUndefined()
  expect(kernel.missing && kernel.retry).toBe(true)
  invoke.mockResolvedValueOnce({ info, result: 'installed' })
  const request = kernel.update(true)
  expect(kernel.installing).toBe(true)
  const transfer = { stage: 'downloading', received: 400, total: 1000 }
  invoke.mock.lastCall![1].progress.onmessage(transfer)
  expect(kernel.progress).toEqual(transfer)
  await Promise.all([request, kernel.update(true)])
  const install = ['install_cli', { progress: expect.any(Channel) }]
  expect(invoke.mock.calls.slice(2)).toEqual([install, install])
  expect(kernel.progress).toBeUndefined()
  expect(kernel.info).toEqual(info)
  expect(kernel.missing || kernel.installing).toBe(false)
  expect(kernel.current).toBe(true)
})

it('shares detection with setup and keeps verified daily offers until local midnight', async () => {
  const { kernel, invoke } = await fixture()
  vi.setSystemTime(new Date(2026, 5, 1, 8))
  invoke.mockResolvedValueOnce(info).mockResolvedValueOnce('2.1.10')
  await Promise.all([kernel.refresh(), kernel.refresh('daily'), kernel.refresh('cached')])
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['cli_info', 'check_cli_update'])
  expect(kernel.release?.available).toBe(true)
  await vi.advanceTimersByTimeAsync(15 * 3_600_000)
  await kernel.refresh('daily')
  expect(invoke).toHaveBeenCalledTimes(2)
  invoke.mockResolvedValueOnce(info).mockResolvedValueOnce('2.1.9')
  await vi.advanceTimersByTimeAsync(3_600_000)
  await kernel.refresh('daily')
  expect(invoke).toHaveBeenCalledTimes(4)
  expect(kernel.release?.available).toBe(false)
})

it('restores only matching same-day CLI offers and still refreshes after ten minutes in Settings', async () => {
  const { kernel, invoke } = await fixture()
  vi.setSystemTime(new Date(2026, 5, 1, 18))
  saveRelease(info, releaseFor(info, '2.1.10', Date.now() - 15 * 3_600_000))
  invoke.mockResolvedValueOnce(info)
  await kernel.refresh('daily')
  expect(kernel.release?.available).toBe(true)
  expect(invoke.mock.calls).toEqual([['cli_info']])
  invoke.mockResolvedValueOnce(info).mockRejectedValueOnce('network')
  await kernel.refresh('cached')
  expect(kernel.release).toBeUndefined()
  expect(kernel.checkFailed).toBe(true)
})

it('rechecks a launcher installed elsewhere and never overwrites an unreadable installation', async () => {
  const { kernel, invoke } = await fixture()
  kernel.markMissing()
  invoke.mockRejectedValueOnce('changed').mockRejectedValueOnce('verify')
  await kernel.update(true)
  expect(kernel.missing).toBe(false)
  expect(kernel.result).toBe('verify')
  invoke.mockResolvedValueOnce(info).mockResolvedValueOnce('2.1.10')
  await kernel.update(true)
  expect(kernel.info).toEqual(info)
  expect(invoke.mock.calls.map(([name]) => name)).toEqual([
    'install_cli',
    'cli_info',
    'cli_info',
    'check_cli_update',
  ])
})

it('does not present an old successful check as current after a failed refresh', async () => {
  const { kernel, invoke } = await fixture()
  saveRelease(info, releaseFor(info, '2.1.9'))
  invoke.mockResolvedValueOnce(info).mockResolvedValueOnce(info).mockRejectedValueOnce('network')
  await kernel.refresh('cached')
  expect(kernel.current).toBe(true)
  expect(invoke).toHaveBeenCalledTimes(1)
  await kernel.refresh('force')
  expect(kernel.checkFailed).toBe(true)
  expect(kernel.current).toBe(false)
  expect(cachedRelease(info)).toBeUndefined()
})

it('coalesces pending checks and ignores a late response after a successful update', async () => {
  const { kernel, invoke } = await fixture()
  let finish!: (version: string) => void
  const pending = new Promise<string>((resolve) => {
    finish = resolve
  })
  const updated = { ...info, version: '2.1.11' }
  invoke
    .mockResolvedValueOnce(info)
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ info: updated, result: 'updated' })
  await kernel.refresh('cached')
  await kernel.refresh('cached')
  expect(kernel.checking).toBe(true)
  expect(invoke).toHaveBeenCalledTimes(2)
  const request = kernel.update()
  expect(invoke).toHaveBeenLastCalledWith('update_cli', {
    expectedPath: info.path,
    progress: expect.any(Channel),
  })
  const progress = invoke.mock.lastCall![1].progress
  progress.onmessage({ stage: 'updating' })
  expect(kernel.progress).toEqual({ stage: 'updating' })
  progress.onmessage({ stage: 'updating', percent: 56 })
  expect(kernel.progress).toEqual({ stage: 'updating', percent: 56 })
  await request
  expect(kernel.progress).toBeUndefined()
  finish('2.1.10')
  await pending
  expect(kernel.release?.latest).toBe('2.1.11')
  expect(cachedRelease(updated)?.available).toBe(false)
  expect(cachedRelease(info)).toBeUndefined()
  await kernel.update()
  expect(invoke).toHaveBeenCalledTimes(3)
})

it('keeps an offer for a matching landing CLI but discards a stale response for another installation', async () => {
  const { kernel, invoke } = await fixture()
  invoke.mockResolvedValueOnce(info).mockResolvedValueOnce('2.1.10')
  await kernel.refresh('daily')
  kernel.recordLanding(info.path, '2.1.9')
  expect(kernel.release?.available).toBe(true)
  let done!: (value: string) => void
  const delayed = new Promise<string>((resolve) => (done = resolve))
  invoke.mockResolvedValueOnce(info).mockReturnValueOnce(delayed)
  await kernel.refresh('force')
  kernel.recordLanding('D:/Tools/claude.exe', '2.1.11')
  done('2.1.10')
  await delayed
  expect(kernel.checking).toBe(false)
  expect(kernel.release).toBeUndefined()
})
