import { afterEach, expect, it, vi } from 'vitest'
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

it('expires after exactly one hour and isolates installation, version and channel', () => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key),
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  })
  const now = Date.now()
  const release = releaseFor(info, '2.1.10', now)
  saveRelease(info, release)
  expect(cachedRelease(info, now + 3599999)).toEqual(release)
  expect(cachedRelease({ ...info, version: '2.1.9' }, now)).toEqual(release)
  expect(cachedRelease(info, now + 3600000)).toBeUndefined()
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
  vi.stubGlobal('window', { setTimeout, clearTimeout })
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
  vi.doMock('@tauri-apps/api/core', () => ({ invoke }))
  const { kernel } = await import('./kernel.svelte')
  return { kernel, invoke }
}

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
  await kernel.update()
  finish('2.1.10')
  await pending
  expect(kernel.release?.latest).toBe('2.1.11')
  expect(cachedRelease(updated)?.available).toBe(false)
  expect(cachedRelease(info)).toBeUndefined()
  await kernel.update()
  expect(invoke).toHaveBeenCalledTimes(3)
})
