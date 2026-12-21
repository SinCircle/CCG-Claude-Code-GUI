import { afterEach, expect, it, vi } from 'vitest'
import { Feed } from './fold/feed'
import { failureDetail, failureLabel } from './turnFailure'

const prompt = { type: 'user', message: { content: 'Check the report' } }
const failed = { type: 'result', subtype: 'error_during_execution', is_error: true }
const raw = 'API Error: 400 {"error":{"message":"Invalid model"},"request":{"key":"private"}}'
const error = {
  type: 'assistant',
  error: 'invalid_request',
  message: { content: [{ type: 'text', text: raw }] },
}

it('keeps one copyable error through the stream, CLI receipt, retry and history replay', () => {
  const feed = new Feed()
  const events = [
    prompt,
    {
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: raw } },
    },
  ]
  const key = feed.display(events, true)[1].key
  const live = [...events, error]
  const notice = { kind: 'notice', error: true, text: 'HTTP 400 · Invalid model' }
  expect(feed.display(live, true)).toMatchObject([{ kind: 'user' }, { ...notice, key }])
  const end = [...live, { ...failed, result: raw, subtype: 'success' }]
  expect(feed.display(end, false)).toMatchObject([{ kind: 'user' }, { ...notice, key }])
  const next = [prompt, { type: 'result', result: 'OK' }]
  expect(feed.display([...end, ...next], false)).toMatchObject([
    { kind: 'user' },
    notice,
    { kind: 'user' },
    { kind: 'assistant', text: 'OK' },
  ])
  const history = [
    prompt,
    { ...error, error: undefined, isApiErrorMessage: true },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Read' }] } },
    ...next,
  ]
  expect(new Feed().display(history, false)[1]).toMatchObject(notice)
})

it('handles result-only errors without dumping JSON, credentials or opaque success markers', () => {
  const errors = ['Timeout', 'Timeout', { error: { message: 'Try again' } }, { secret: 'hidden' }]
  expect(failureDetail({ ...failed, errors })).toBe('Timeout\nTry again')
  expect(failureDetail({ ...failed, errors: 'Access denied' })).toBe('Access denied')
  expect(failureDetail({ ...failed, result: 'success' })).toBe('')
  expect(failureLabel('error_max_turns', 'zh')).toContain('轮次上限')
  expect(failureLabel('success', 'en')).not.toContain('success')
  expect(failureDetail({ error: 'Authorization: Bearer secret\nx-api-key: hidden' })).toBe(
    'Authorization: Bearer •••\nx-api-key: •••',
  )
})

async function chat() {
  vi.stubGlobal('window', { setTimeout, __TAURI_INTERNALS__: { invoke: async () => {} } })
  vi.stubGlobal('innerWidth', 1200)
  vi.stubGlobal('localStorage', { getItem: () => '' })
  vi.stubGlobal('navigator', { language: 'en' })
  const app = (await import('./session.svelte')).ui.app
  app.view = 'chat'
  app.status = 'ready'
  vi.spyOn(app, 'control').mockResolvedValue({})
  await app.turn({ text: 'Check the report', files: [] })
  return app
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('recovers the failed prompt, never advances the queue and keeps child errors local', async () => {
  const app = await chat()
  app.queue = [{ text: 'Next', files: [] }]
  app.consume({ ...failed, parent_tool_use_id: 'child' })
  expect(app.busy).toBe(true)
  app.consume(error)
  app.consume({ type: 'result', subtype: 'success', result: raw })
  expect(app.busy).toBe(false)
  expect(app.draft.text).toBe('Check the report')
  expect(app.queue[0].text).toBe('Next')
  expect(app.error).toBe('')
  expect(new Feed().display(app.events, false)).toMatchObject([
    { kind: 'user' },
    { kind: 'notice', error: true, text: 'HTTP 400 · Invalid model' },
  ])
})

it.each([
  [failed, '529 Service overloaded'],
  [{ type: 'ccg_exit', error: 'Could not read config' }, 'Could not read config'],
  [{ type: 'ccg_error', error: 'Pipe closed' }, 'Pipe closed'],
] as const)('keeps the most specific reason after a retry (%s)', async (event, reason) => {
  const app = await chat()
  app.consume({ type: 'system', subtype: 'api_retry', error_status: 529, attempt: 2 })
  app.consume(event)
  expect(app.busy).toBe(false)
  expect(app.retry).toBe('')
  expect(new Feed().display(app.events, false).at(-1)).toMatchObject({
    kind: 'notice',
    error: true,
    text: reason,
  })
})

it.each([failed, { type: 'ccg_exit' }])(
  'does not treat an intentional stop as a crash (%s)',
  async (event) => {
    const app = await chat()
    await app.interrupt()
    app.consume({ type: 'user', message: { content: '[Request interrupted by user]' } })
    app.consume(event)
    expect(new Feed().display(app.events, false)).toMatchObject([
      { kind: 'user' },
      { kind: 'notice', interrupted: true },
    ])
    expect(app.draft.text).toBe('')
    expect(app.error).toBe('')
  },
)
