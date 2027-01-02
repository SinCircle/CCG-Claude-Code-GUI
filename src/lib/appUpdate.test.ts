import { afterEach, expect, it, vi } from 'vitest'
import { Channel } from '@tauri-apps/api/core'
import { version } from '../../package.json'

const interval = 12 * 3_600_000
const grace = 5 * 60_000
const idle = { blocked: () => false, context: () => ({}) }
const automatic = 'cf:ccgAutoUpdate'
const cache = 'cf:ccgUpdateCheck'
const latest = '999.0.0'
const current = { latest: version, available: false }
const update = { latest, available: true }
const installed = { latest, available: false }
const check = ['check_ccg_update']
const download = ['download_ccg_update', { expectedVersion: latest, progress: expect.any(Channel) }]
const restart = ['restart_ccg', { expectedVersion: latest }]
const install = ['install_ccg_update', { expectedVersion: latest }]
const recovery = 'cf:ccgUpdateRecovery'
const task = {
  id: 'saved',
  cwd: 'D:/work',
  checkpoint: 'prompt',
  model: '',
  effort: '',
  permission: 'default',
}

async function fixture() {
  vi.useFakeTimers()
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key),
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  })
  vi.stubGlobal('window', {
    setTimeout,
    clearTimeout,
    __TAURI_INTERNALS__: { transformCallback: vi.fn() },
  })
  const invoke = vi.fn()
  vi.doMock('@tauri-apps/api/core', () => ({ invoke, Channel }))
  const { appUpdate } = await import('./appUpdate.svelte')
  return { updater: appUpdate, invoke, store }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.doUnmock('@tauri-apps/api/core')
  vi.resetModules()
})

it('records a first launch without showing old notes, even when no backup is accessible', async () => {
  const { updater, invoke, store } = await fixture()
  invoke.mockRejectedValueOnce(new Error('missing'))
  updater.start(idle)
  expect(await updater.changesSince()).toBeUndefined()
  expect(store.get('cf:ccgChangelogVersion')).toBe(version)
  expect(await updater.changesSince()).toBeUndefined()
  expect(invoke.mock.calls).toEqual([['previous_ccg_version']])
})

it('migrates an older cycle and remembers unread versions across launches', async () => {
  const { updater, invoke, store } = await fixture()
  store.set('cf:ccgUpdateCycle', JSON.stringify({ version: '0.4.73', at: 1 }))
  invoke.mockResolvedValueOnce(null)
  updater.start(idle)
  expect(await updater.changesSince()).toBe('0.4.73')
  expect(await updater.changesSince()).toBe('0.4.73')
  updater.markChangesShown()
  expect(await updater.changesSince()).toBeUndefined()
  expect(store.get('cf:ccgChangelogVersion')).toBe(version)
  expect(invoke).toHaveBeenCalledTimes(1)
})

it('prefers the verified previous binary over a prewritten update cycle and skips downgrades', async () => {
  const { updater, invoke, store } = await fixture()
  store.set('cf:ccgUpdateCycle', JSON.stringify({ version, at: 1 }))
  invoke.mockResolvedValueOnce('0.4.74')
  updater.start(idle)
  expect(await updater.changesSince()).toBe('0.4.74')
  for (const from of [latest, '0.4.bad', version]) {
    store.set('cf:ccgChangelogVersion', from)
    expect(await updater.changesSince()).toBeUndefined()
    expect(store.get('cf:ccgChangelogVersion')).toBe(version)
  }
})

it('never polls in the background by default and only installs the selected release once', async () => {
  const { updater, invoke, store } = await fixture()
  updater.start(idle)
  await vi.advanceTimersByTimeAsync(interval * 2)
  expect(updater.automatic).toBe(false)
  expect(invoke).not.toHaveBeenCalled()
  invoke
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(installed)
  await updater.check()
  expect(updater.release?.available).toBe(false)
  await Promise.all([updater.check(), updater.check(), updater.download()])
  expect(updater.release?.latest).toBe(latest)
  expect(invoke.mock.calls).toEqual([check, check])
  await Promise.all([updater.download(), updater.download(), updater.check()])
  expect(updater.installed).toBe(latest)
  expect(store.has(cache)).toBe(false)
  updater.setAutomatic(true)
  await vi.advanceTimersByTimeAsync(interval)
  await updater.check()
  expect(invoke.mock.calls).toEqual([check, check, download, install, restart])
})

it('keeps a daily offer across restarts past 12 hours, but never across version changes', async () => {
  const { updater, invoke, store } = await fixture()
  vi.setSystemTime(new Date(2026, 5, 1, 15))
  store.set(cache, JSON.stringify({ version, latest, checked: Date.now() - interval - 1 }))
  const stop = updater.start(idle)
  await updater.check('daily')
  expect(updater.release?.available).toBe(true)
  stop()
  store.set(cache, JSON.stringify({ version: '0.0.0', latest, checked: Date.now() }))
  updater.start(idle)
  expect(updater.release).toBeUndefined()
  expect(invoke).not.toHaveBeenCalled()
})

it('uses local midnight for daily checks and shares the in-flight request with setup and Settings', async () => {
  const { updater, invoke } = await fixture()
  vi.setSystemTime(new Date(2026, 5, 1, 23, 59))
  invoke.mockResolvedValueOnce(current).mockResolvedValueOnce(update).mockResolvedValueOnce(current)
  updater.start(idle)
  const setup = updater.check('cached')
  await updater.check('daily')
  expect(updater.release?.available).toBe(false)
  await setup
  await updater.check('daily')
  expect(invoke.mock.calls).toEqual([check])
  await vi.advanceTimersByTimeAsync(60_000)
  await updater.check('daily')
  await updater.check('cached')
  expect(invoke.mock.calls).toEqual([check, check])
  expect(updater.release?.available).toBe(true)
  await vi.advanceTimersByTimeAsync(interval)
  await updater.check('daily')
  expect(updater.release?.available).toBe(true)
  expect(invoke.mock.calls).toEqual([check, check])
  await updater.check('cached')
  expect(invoke.mock.calls).toEqual([check, check, check])
  expect(updater.release?.available).toBe(false)
})

it('does not retry an offline welcome check on entry but keeps manual checks available', async () => {
  const { updater, invoke } = await fixture()
  invoke.mockRejectedValueOnce('network').mockResolvedValueOnce(current)
  updater.start(idle)
  await updater.check('daily')
  await updater.check('daily')
  expect(invoke.mock.calls).toEqual([check])
  await updater.check()
  expect(invoke.mock.calls).toEqual([check, check])
  expect(updater.error).toBeUndefined()
})

it('tracks transfer bytes per attempt and discards late progress after failure or completion', async () => {
  const { updater, invoke } = await fixture()
  updater.start({ ...idle, blocked: () => true })
  invoke.mockResolvedValueOnce(update).mockRejectedValueOnce('network')
  await updater.check()
  const first = updater.download()
  const previous = invoke.mock.lastCall![1].progress
  expect(updater.progress).toEqual({ stage: 'checking' })
  const partial = { stage: 'downloading', received: 512, total: 2048 }
  previous.onmessage(partial)
  expect(updater.progress).toEqual(partial)
  await first
  expect(updater.progress).toBeUndefined()

  invoke.mockResolvedValueOnce(update).mockResolvedValueOnce(update)
  await updater.check()
  const retry = updater.download()
  const current = invoke.mock.lastCall![1].progress
  current.onmessage({ stage: 'verifying' })
  previous.onmessage(partial)
  expect(updater.progress).toEqual({ stage: 'verifying' })
  await retry
  current.onmessage(partial)
  expect(updater.phase).toBe('prompt')
  expect(updater.progress).toBeUndefined()
})

it('opts in immediately, persists the switch, and updates automatically on the next 12-hour check', async () => {
  const { updater, invoke, store } = await fixture()
  invoke
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(installed)
  updater.start(idle)
  updater.setAutomatic(true)
  expect(store.get(automatic)).toBe('1')
  await vi.advanceTimersByTimeAsync(interval - 1)
  expect(invoke.mock.calls).toEqual([check])
  await vi.advanceTimersByTimeAsync(1)
  expect(updater.phase).toBe('waiting')
  await vi.advanceTimersByTimeAsync(grace - 1)
  expect(invoke.mock.calls).toEqual([check, check, download])
  await vi.advanceTimersByTimeAsync(1)
  expect(invoke.mock.calls).toEqual([check, check, download, install, restart])
  expect(updater.installed).toBe(latest)
})

it('honors opt-out during a startup check without discarding the manual update option', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  invoke.mockResolvedValueOnce(update)
  updater.start(idle)
  expect(updater.phase).toBe('checking')
  updater.setAutomatic(false)
  expect(store.get(automatic)).toBe('0')
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.release?.available).toBe(true)
  await vi.advanceTimersByTimeAsync(interval * 2)
  expect(invoke.mock.calls).toEqual([check])
})

it('drops a failed check or install, reports the reason, and waits 12 hours to retry automatically', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  store.set(cache, '{broken')
  invoke.mockResolvedValueOnce(update).mockRejectedValueOnce('verify').mockRejectedValueOnce('network')
  const stop = updater.start(idle)
  await vi.advanceTimersByTimeAsync(interval - 1)
  expect(invoke.mock.calls).toEqual([check, download])
  expect(updater.error?.[1]).toContain('Verification')
  expect(updater.installed).toBe('')
  expect(store.has(cache)).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(updater.error?.[1]).toContain('GitHub')
  stop()
  await vi.advanceTimersByTimeAsync(interval)
  expect(invoke.mock.calls).toEqual([check, download, check])
})

it('does not install inconsistent release data or report success if the release changed', async () => {
  const { updater, invoke } = await fixture()
  updater.start(idle)
  invoke
    .mockResolvedValueOnce({ ...current, available: true })
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(current)
  await updater.check()
  await updater.download()
  expect(invoke.mock.calls).toEqual([check])
  await updater.check()
  await updater.download()
  expect(updater.installed).toBe('')
  expect(updater.error?.[1]).toContain('changed')
})

it('waits for a decision then counts five continuous idle minutes, including interaction resets', async () => {
  const { updater, invoke } = await fixture()
  let blocked = false
  const context = { cwd: 'D:\\work', sessionId: 'saved' }
  updater.start({ blocked: () => blocked, context: () => context })
  invoke.mockResolvedValueOnce(update).mockResolvedValueOnce(update).mockResolvedValueOnce(installed)
  await updater.check()
  const pending = updater.download()
  blocked = true
  await pending
  expect(updater.phase).toBe('prompt')
  await vi.advanceTimersByTimeAsync(interval)
  expect(invoke.mock.calls).toEqual([check, download])
  updater.whenIdle()
  await vi.advanceTimersByTimeAsync(grace)
  blocked = false
  updater.activity()
  await vi.advanceTimersByTimeAsync(grace - 1)
  blocked = true
  updater.activity()
  await vi.advanceTimersByTimeAsync(grace)
  blocked = false
  updater.activity()
  await vi.advanceTimersByTimeAsync(grace - 1)
  updater.activity()
  await vi.advanceTimersByTimeAsync(grace - 1)
  expect(invoke.mock.calls).toEqual([check, download])
  await vi.advanceTimersByTimeAsync(1)
  expect(invoke.mock.calls).toEqual([
    check,
    download,
    install,
    ['restart_ccg', { expectedVersion: latest, ...context }],
  ])
})

it('requires confirmation again if an idle update is brought forward during a task', async () => {
  const { updater, invoke } = await fixture()
  updater.start({ ...idle, blocked: () => true })
  invoke.mockResolvedValueOnce(update).mockResolvedValueOnce(update).mockResolvedValueOnce(installed)
  await updater.check()
  await updater.download()
  updater.whenIdle()
  await updater.updateNow()
  expect(updater.phase).toBe('prompt')
  expect(invoke.mock.calls).toEqual([check, download])
  await Promise.all([updater.updateNow(), updater.updateNow()])
  expect(invoke.mock.calls).toEqual([check, download, install, restart])
})

it('captures the last running turns and consumes only the matching replacement key once', async () => {
  const { updater, invoke, store } = await fixture()
  let tasks = [{ ...task, id: 'finished' }]
  updater.start({ blocked: () => true, context: () => ({ tasks }) })
  invoke
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(update)
    .mockImplementationOnce(async () => {
      tasks = [task]
      return installed
    })
  await updater.check()
  await updater.download()
  expect(store.has(recovery)).toBe(false)
  await updater.updateNow()
  const record = JSON.parse(store.get(recovery)!)
  expect(record.tasks).toEqual([task])
  expect(record.target).toBe(latest)
  expect(invoke.mock.calls.at(-1)).toEqual([
    'restart_ccg',
    { expectedVersion: latest, recoveryKey: record.key },
  ])
  const { takeUpdateTasks } = await import('./updateRecovery')
  const launch = async (key: string | null, target = version) => {
    store.set(recovery, JSON.stringify({ ...record, target, tasks: [task, task, null] }))
    invoke.mockResolvedValueOnce(key)
    return takeUpdateTasks()
  }
  expect(await launch(null)).toEqual([])
  expect(await launch('not-the-key')).toEqual([])
  expect(await launch(record.key, latest)).toEqual([])
  expect(await launch(record.key)).toEqual([task])
  expect(await takeUpdateTasks()).toEqual([])
  expect(store.has(recovery)).toBe(false)
})

it('clears a failed restart and samples tasks again on retry', async () => {
  const { updater, invoke, store } = await fixture()
  let running = true
  updater.start({ blocked: () => running, context: () => ({ tasks: running ? [task] : [] }) })
  invoke
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(installed)
    .mockRejectedValueOnce('restart_failed')
  await updater.check()
  await updater.download()
  await updater.updateNow()
  expect(store.has(recovery)).toBe(false)
  running = false
  await updater.updateNow()
  expect(invoke.mock.calls.at(-1)).toEqual(restart)
  expect(store.has(recovery)).toBe(false)
})

it('defers confirmed updates for ephemeral work and allows cancelling the wait', async () => {
  const { updater, invoke } = await fixture()
  let hold = true
  updater.start({ ...idle, blocked: () => true, mustFinish: () => hold })
  invoke.mockResolvedValueOnce(update).mockResolvedValueOnce(update)
  await updater.check()
  await updater.download()
  await updater.updateNow()
  expect(updater.finishing).toBe(true)
  updater.cancel()
  hold = false
  await updater.finishPending()
  expect(invoke.mock.calls).toEqual([check, download])
  invoke.mockResolvedValueOnce(update).mockImplementationOnce(async () => {
    hold = true
    return installed
  })
  await updater.download()
  await updater.updateNow()
  expect(updater.finishing).toBe(true)
  hold = false
  await Promise.all([updater.finishPending(), updater.finishPending()])
  expect(invoke.mock.calls).toEqual([check, download, download, install, restart])
})

it('does not chain another release onto a just-completed update, even after reopening', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  const restarted_at = Date.now()
  invoke
    .mockResolvedValueOnce({ ...update, restarted_at })
    .mockResolvedValueOnce({ ...update, restarted_at })
    .mockResolvedValueOnce({ ...update, restarted_at })
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(installed)
  const stop = updater.start(idle)
  await vi.advanceTimersByTimeAsync(grace)
  expect(invoke.mock.calls).toEqual([check])
  expect(updater.release?.available).toBe(true)
  await updater.check()
  expect(invoke.mock.calls).toEqual([check, check])
  stop()
  vi.resetModules()
  const { appUpdate: reopened } = await import('./appUpdate.svelte')
  reopened.start(idle)
  await vi.advanceTimersByTimeAsync(interval - grace - 1)
  expect(invoke.mock.calls).toEqual([check, check])
  await vi.advanceTimersByTimeAsync(1)
  expect(invoke.mock.calls).toEqual([check, check, check, download])
  await vi.advanceTimersByTimeAsync(grace)
  expect(invoke.mock.calls).toEqual([check, check, check, download, install, restart])
})

it('treats replacing the executable as a new update cycle, without hiding newer offers', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  store.set('cf:ccgUpdateCycle', JSON.stringify({ version: '0.0.1', at: 0 }))
  invoke.mockResolvedValue(update)
  updater.start(idle)
  await updater.check('daily')
  expect(updater.release?.latest).toBe(latest)
  await vi.advanceTimersByTimeAsync(interval - 1)
  expect(invoke.mock.calls).toEqual([check])
  await vi.advanceTimersByTimeAsync(1)
  expect(invoke.mock.calls).toEqual([check, check, download])
})

it('leaves a newly offered release available for explicit installation after an update', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  invoke
    .mockResolvedValueOnce({ ...update, restarted_at: Date.now() })
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(installed)
  updater.start(idle)
  await vi.advanceTimersByTimeAsync(0)
  await updater.download()
  await vi.advanceTimersByTimeAsync(interval * 2)
  expect(invoke.mock.calls).toEqual([check, download, install, restart])
})

it('cancels the old idle deadline when a manual update takes over', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  invoke.mockResolvedValueOnce(update).mockResolvedValueOnce(update).mockResolvedValueOnce(installed)
  updater.start(idle)
  await vi.advanceTimersByTimeAsync(grace - 1)
  await updater.download()
  expect(invoke.mock.calls).toEqual([check, download, install, restart])
  await vi.advanceTimersByTimeAsync(interval * 2)
  expect(invoke.mock.calls).toEqual([check, download, install, restart])
})

it('dismissing a manual prompt disarms a queued update without changing the preference', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  let blocked = true
  invoke.mockResolvedValueOnce(update).mockResolvedValueOnce(update).mockResolvedValueOnce(update)
  updater.start({ ...idle, blocked: () => blocked })
  await vi.advanceTimersByTimeAsync(0)
  await updater.updateNow()
  expect(updater.phase).toBe('prompt')
  updater.cancel()
  blocked = false
  updater.activity()
  await updater.check()
  await vi.advanceTimersByTimeAsync(grace * 2)
  expect(store.get(automatic)).toBe('1')
  expect(updater.phase).toBe('idle')
  expect(invoke.mock.calls).toEqual([check, download, check])
})

it('rechecks new work after file replacement without installing twice', async () => {
  const { updater, invoke } = await fixture()
  let blocked = false
  updater.start({ ...idle, blocked: () => blocked })
  invoke
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(update)
    .mockImplementationOnce(async () => {
      blocked = true
      return installed
    })
  await updater.check()
  await updater.download()
  expect(updater.phase).toBe('prompt')
  expect(invoke.mock.calls).toEqual([check, download, install])
  updater.cancel()
  blocked = false
  updater.activity()
  await vi.advanceTimersByTimeAsync(grace * 2)
  expect(invoke.mock.calls).toEqual([check, download, install])
  await updater.updateNow()
  expect(invoke.mock.calls).toEqual([check, download, install, restart])
})

it('leaves an installed update for manual relaunch if restart fails', async () => {
  const { updater, invoke } = await fixture()
  updater.start(idle)
  invoke
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(installed)
    .mockRejectedValueOnce('restart_failed')
  await updater.check()
  await updater.download()
  expect(updater.error?.[1]).toContain('Quit and reopen')
  expect(updater.installed).toBe(latest)
  expect(updater.committing).toBe(false)
  await vi.advanceTimersByTimeAsync(interval * 2)
  expect(invoke.mock.calls).toEqual([check, download, install, restart])
  await Promise.all([updater.restart(), updater.restart()])
  expect(invoke.mock.calls).toEqual([check, download, install, restart, restart])
  expect(updater.error).toBeUndefined()
})

it('cancels a deferred automatic install when the switch is turned off', async () => {
  const { updater, invoke } = await fixture()
  let blocked = true
  updater.start({ ...idle, blocked: () => blocked })
  invoke.mockResolvedValueOnce(update).mockResolvedValueOnce(update)
  updater.setAutomatic(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.phase).toBe('waiting')
  blocked = false
  updater.activity()
  updater.setAutomatic(false)
  await vi.advanceTimersByTimeAsync(interval * 2)
  expect(invoke.mock.calls).toEqual([check, download])
})

it('silently waits again when work arrives during an automatic install', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  let blocked = true
  invoke
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(update)
    .mockImplementationOnce(async () => {
      blocked = true
      return installed
    })
  updater.start({ ...idle, blocked: () => blocked })
  await vi.advanceTimersByTimeAsync(grace * 2)
  expect(updater.phase).toBe('waiting')
  expect(invoke.mock.calls).toEqual([check, download])
  blocked = false
  updater.activity()
  await vi.advanceTimersByTimeAsync(grace * 2)
  expect(updater.phase).toBe('waiting')
  expect(invoke.mock.calls).toEqual([check, download, install])
  blocked = false
  updater.activity()
  await vi.advanceTimersByTimeAsync(grace)
  expect(invoke.mock.calls).toEqual([check, download, install, restart])
})

it('keeps a downloaded release manual when auto-update is disabled during transfer', async () => {
  const { updater, invoke } = await fixture()
  invoke.mockResolvedValueOnce(update).mockImplementationOnce(async () => {
    updater.setAutomatic(false)
    return update
  })
  updater.start(idle)
  updater.setAutomatic(true)
  await vi.advanceTimersByTimeAsync(interval)
  expect(updater.phase).toBe('idle')
  expect(updater.release?.available).toBe(true)
  expect(invoke.mock.calls).toEqual([check, download])
})

it('uses a ten-minute settings cache without shortening the 12-hour background interval', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  invoke.mockResolvedValue(current)
  updater.start(idle)
  await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
  await updater.check('cached')
  expect(invoke.mock.calls).toEqual([check])
  await vi.advanceTimersByTimeAsync(1)
  await updater.check('cached')
  await updater.check('cached')
  expect(invoke.mock.calls).toEqual([check, check])
  await updater.check()
  await vi.advanceTimersByTimeAsync(interval - 1)
  expect(invoke.mock.calls).toEqual([check, check, check])
  await vi.advanceTimersByTimeAsync(1)
  expect(invoke.mock.calls).toEqual([check, check, check, check])
})

it.each([true, false])('honors server cooldown even on manual clicks, automatic=%s', async (enabled) => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, enabled ? '1' : '0')
  invoke.mockRejectedValueOnce({ retry_after: 75 }).mockResolvedValueOnce(current)
  updater.start(idle)
  if (!enabled) await updater.check()
  await vi.advanceTimersByTimeAsync(75_999)
  expect(updater.error?.[1]).toContain('rate limit')
  await updater.check()
  await updater.check('cached')
  expect(invoke.mock.calls).toEqual([check])
  await vi.advanceTimersByTimeAsync(1)
  expect(updater.limitedUntil).toBe(0)
  expect(updater.error).toBeUndefined()
  expect(invoke.mock.calls).toEqual(enabled ? [check, check] : [check])
})

it('backs off after temporary outages, then returns to the usual schedule', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  invoke
    .mockRejectedValueOnce('network')
    .mockRejectedValueOnce('timeout')
    .mockRejectedValueOnce('unavailable')
    .mockResolvedValue(current)
  updater.start(idle)
  for (const [i, delay] of [60_000, 300_000, 900_000, interval].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(invoke).toHaveBeenCalledTimes(i + 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(invoke).toHaveBeenCalledTimes(i + 2)
  }
})

it('cancels the next automatic retry when the switch is turned off', async () => {
  const { updater, invoke, store } = await fixture()
  store.set(automatic, '1')
  invoke.mockRejectedValueOnce('network')
  updater.start(idle)
  await vi.advanceTimersByTimeAsync(1)
  updater.setAutomatic(false)
  await vi.advanceTimersByTimeAsync(interval)
  expect(invoke.mock.calls).toEqual([check])
})
