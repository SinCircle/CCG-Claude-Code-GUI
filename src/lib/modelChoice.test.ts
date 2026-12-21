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
