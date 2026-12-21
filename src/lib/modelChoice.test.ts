import { afterEach, expect, it, vi } from 'vitest'

async function picker() {
  vi.stubGlobal('window', { setTimeout })
  vi.stubGlobal('innerWidth', 1200)
  vi.stubGlobal('localStorage', { getItem: () => '' })
  vi.stubGlobal('navigator', { language: 'en' })
  const app = (await import('./session.svelte')).ui.app
  app.status = 'ready'
  return app
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('keeps the last model and subsequent effort across overlapping CLI requests', async () => {
  const app = await picker()
  const applied = { model: '', effort: '' }
  const calls = vi.spyOn(app, 'control').mockImplementation(async (request) => {
    if (request.subtype === 'set_model') applied.model = request.model
    if (request.subtype === 'apply_flag_settings') applied.effort = request.settings.effortLevel
    if (request.subtype === 'get_settings') return { applied: { ...applied } }
    return {}
  })
  const first = app.configure('model', 'one')
  void app.configure('effort', 'low')
  void app.configure('model', 'two')
  void app.configure('effort', 'medium')
  void app.configure('effort', 'xhigh')
  expect(app.choice).toEqual({ model: 'two', effort: 'xhigh' })
  await first
  expect(
    calls.mock.calls.map(([request]) => request).filter((r) => r.subtype !== 'get_settings'),
  ).toEqual([
    { subtype: 'set_model', model: 'one' },
    { subtype: 'set_model', model: 'two' },
    { subtype: 'apply_flag_settings', settings: { effortLevel: 'xhigh' } },
  ])
  expect([app.model, app.actualEffort]).toEqual(['two', 'xhigh'])
  expect(app.choice).toEqual({})
  expect(app.configuring).toBe(false)
})

it('never applies the requested effort to the previous model if the CLI rejects a change', async () => {
  const app = await picker()
  const calls = vi.spyOn(app, 'control').mockRejectedValueOnce(new Error('unavailable'))
  const first = app.configure('model', 'two')
  void app.configure('effort', 'xhigh')
  await first
  expect(calls).toHaveBeenCalledTimes(1)
  expect(app.choice).toEqual({})
  expect(app.configuring).toBe(false)
  expect(app.actualEffort).toBe('')
  expect(app.error).toBeTruthy()
})

it('keeps the raw model with an effort-only change when returning to the project', async () => {
  const first = await picker()
  const { ui } = await import('./session.svelte')
  first.status = 'off'
  await first.enter('D:/Work/Alpha')
  const alpha = ui.app
  const applied = { model: 'provider/alpha[1m]', effort: 'low' }
  vi.spyOn(alpha, 'control').mockImplementation(async (request) => {
    if (request.subtype === 'apply_flag_settings') applied.effort = request.settings.effortLevel
    return { applied: { ...applied } }
  })
  alpha.status = 'ready'
  await alpha.syncSettings()
  await alpha.configure('effort', 'xhigh')
  alpha.status = 'off'
  await alpha.enter('E:/Work/Alpha')
  expect([ui.app.model, ui.app.effort]).toEqual(['', ''])
  await ui.app.enter('d:/work/ALPHA/')
  expect([ui.app.model, ui.app.effort]).toEqual(['provider/alpha[1m]', 'xhigh'])
})

it('never restores an unsupported effort or a rejected pending model', async () => {
  const first = await picker()
  const { ui } = await import('./session.svelte')
  first.status = 'off'
  await first.enter('D:/Alpha')
  const alpha = ui.app
  alpha.status = 'ready'
  alpha.models = [{ value: 'alpha', displayName: 'Alpha', supportsEffort: false }]
  vi.spyOn(alpha, 'control')
    .mockResolvedValueOnce({ applied: { model: 'alpha', effort: 'medium' } })
    .mockRejectedValueOnce(new Error('unavailable'))
  await alpha.syncSettings()
  await alpha.configure('model', 'unavailable')
  alpha.status = 'off'
  await alpha.enter('D:/Beta')
  await ui.app.enter('D:/Alpha')
  expect([ui.app.model, ui.app.effort]).toEqual(['alpha', ''])
})
