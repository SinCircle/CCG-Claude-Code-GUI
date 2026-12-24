import { afterEach, expect, it, vi } from 'vitest'

async function picker(values = new Map<string, string>()) {
  vi.stubGlobal('window', { setTimeout })
  vi.stubGlobal('innerWidth', 1200)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) || '',
    setItem: (key: string, value: string) => values.set(key, value),
  })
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

it('starts a fresh chat with the live mode, raw model and requested effort after pending changes', async () => {
  const values = new Map([['cf:globalPermission', 'acceptEdits']])
  const first = await picker(values)
  const { ui } = await import('./session.svelte')
  first.status = 'off'
  await first.enter('D:/Alpha')
  const previous = ui.app
  previous.defaultProject = previous.cwd
  previous.status = 'ready'
  previous.permission = 'plan'
  previous.draft.text = 'unrelated draft'
  previous.toolbar = { model: 'Friendly name', effort: 'Extra high', permission: 'default' }
  const applied = { model: 'old', effort: 'high' }
  vi.spyOn(previous, 'control').mockImplementation(async (request) => {
    if (request.subtype === 'set_model') applied.model = request.model
    return { applied: { ...applied } }
  })
  const pending = previous.configure('model', 'provider/model[1m]')
  void previous.configure('effort', 'max')
  const launch = previous.newChat()
  previous.status = 'off'
  await Promise.all([launch, pending])
  for (let i = 0; i < 2; i++) {
    const chat = ui.app
    expect(chat).not.toBe(previous)
    expect([chat.permission, chat.model, chat.effort]).toEqual(['plan', 'provider/model[1m]', 'max'])
    expect(chat.draft.text).toBe('')
    await chat.newChat()
  }
})

it('never inherits unconfirmed bypass from a CLI mode or a toolbar label', async () => {
  const first = await picker()
  const { ui } = await import('./session.svelte')
  first.status = 'off'
  await first.enter('D:/Alpha')
  const previous = ui.app
  previous.defaultProject = previous.cwd
  previous.permission = 'bypassPermissions'
  previous.status = 'ready'
  vi.spyOn(previous, 'control').mockResolvedValue({ applied: { model: 'provider/raw' } })
  await previous.syncSettings()
  previous.status = 'off'
  await previous.newChat()
  expect(ui.app.model).toBe('provider/raw')
  expect(ui.app.permission).toBe('default')
})

it('keeps CLI defaults until connected and waits for a model queued during effort correction', async () => {
  const first = await picker()
  const { ui } = await import('./session.svelte')
  first.status = 'off'
  await first.enter('D:/Alpha')
  await ui.app.newChat()
  const chat = ui.app
  expect(chat.permissionLabel).toBe('')
  chat.status = 'ready'
  chat.effort = 'max'
  const applied = { model: 'old', effort: 'low' }
  let release!: () => void
  const pending = new Promise<void>((resolve) => (release = resolve))
  vi.spyOn(chat, 'control').mockImplementation(async (request) => {
    if (request.subtype === 'apply_flag_settings') {
      await pending
      applied.effort = request.settings.effortLevel
    }
    if (request.subtype === 'set_model') applied.model = request.model
    return { applied: { ...applied } }
  })
  const refresh = chat.syncSettings()
  await vi.waitFor(() => expect(chat.configuring).toBe(true))
  void chat.configure('model', 'new')
  const next = chat.newChat()
  expect(ui.app).toBe(chat)
  chat.status = 'off'
  release()
  await Promise.all([refresh, next])
  expect([ui.app.model, ui.app.effort]).toEqual(['new', 'max'])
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

it('keeps a pending effort when a later model is selected, without a duplicate write', async () => {
  const app = await picker()
  const applied = { model: 'start', effort: 'low' }
  const changes: string[] = []
  vi.spyOn(app, 'control').mockImplementation(async (request) => {
    if (request.subtype === 'set_model') changes.push((applied.model = request.model))
    if (request.subtype === 'apply_flag_settings')
      changes.push((applied.effort = request.settings.effortLevel))
    return { applied: { ...applied } }
  })
  await app.syncSettings()
  const first = app.configure('model', 'one')
  void app.configure('effort', 'max')
  void app.configure('model', 'two')
  await first
  expect(changes).toEqual(['one', 'two', 'max'])
  expect([app.model, app.effort, app.actualEffort]).toEqual(['two', 'max', 'max'])
})

it('retains Max across unsupported and capped models without repeatedly overriding a limit', async () => {
  const app = await picker()
  app.models = [
    { value: 'fixed', displayName: 'Fixed', supportsEffort: false },
    { value: 'limited', displayName: 'Limited', supportedEffortLevels: ['low', 'high'] },
  ]
  const applied = { model: 'start', effort: 'high' }
  const writes: string[] = []
  vi.spyOn(app, 'control').mockImplementation(async (request) => {
    if (request.subtype === 'set_model') {
      applied.model = request.model
      applied.effort = 'high'
    }
    if (request.subtype === 'apply_flag_settings') {
      writes.push(request.settings.effortLevel)
      if (applied.model !== 'capped') applied.effort = request.settings.effortLevel
    }
    return { applied: { ...applied }, levels: { capped: 'low' } }
  })
  await app.configure('effort', 'max')
  for (const model of ['fixed', 'limited', 'capped']) {
    await app.configure('model', model)
    await app.syncSettings()
    expect([app.effort, app.actualEffort]).toEqual(['max', 'high'])
  }
  expect(writes).toEqual(['max', 'max'])
  await app.configure('model', 'start')
  expect([app.effort, app.actualEffort]).toEqual(['max', 'max'])
  expect(writes).toEqual(['max', 'max', 'max'])
})

it('restores only a confirmed manual level for new chats and clears it on /effort auto', async () => {
  const values = new Map([
    ['cf:toolbar:d:/alpha', JSON.stringify({ model: 'Shown', effort: 'medium' })],
    ['cf:effort:d:/beta', 'invalid'],
  ])
  const first = await picker(values)
  const { ui } = await import('./session.svelte')
  first.status = 'off'
  await first.enter('D:/Alpha')
  expect(ui.app.effort).toBe('')
  ui.app.status = 'ready'
  vi.spyOn(ui.app, 'control').mockResolvedValue({ applied: { model: 'test', effort: 'high' } })
  await ui.app.configure('effort', 'max')
  expect(ui.app.actualEffort).toBe('high')
  ui.app.status = 'off'
  await ui.app.enter('d:/ALPHA/')
  expect(ui.app.effort).toBe('max')
  ui.app.status = 'ready'
  vi.spyOn(ui.app, 'control').mockResolvedValue({ applied: { model: 'test', effort: 'low' } })
  await ui.app.configure('effort', 'auto')
  expect([ui.app.effort, ui.app.actualEffort]).toEqual(['', 'low'])
  ui.app.status = 'off'
  await ui.app.enter('D:/Alpha')
  expect(ui.app.effort).toBe('')
  await ui.app.enter('D:/Beta')
  expect(ui.app.effort).toBe('')
})

it('keeps a new choice made while the CLI is rejecting an automatic correction', async () => {
  const app = await picker()
  app.effort = 'max'
  const applied = { model: 'alpha', effort: 'high' }
  const writes: string[] = []
  vi.spyOn(app, 'control').mockImplementation(async (request) => {
    if (request.subtype === 'apply_flag_settings') {
      const level = request.settings.effortLevel
      writes.push(level)
      if (level === 'max') {
        void app.configure('effort', 'medium')
        throw new Error('Max unavailable')
      }
      applied.effort = level
    }
    return { applied: { ...applied } }
  })
  await app.syncSettings()
  expect(writes).toEqual(['max', 'medium'])
  expect([app.effort, app.actualEffort, app.error]).toEqual(['medium', 'medium', ''])
})
