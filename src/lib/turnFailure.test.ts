import { afterEach, expect, it, vi } from 'vitest'
import { Feed } from './fold/feed'
import { failureDetail, failureLabel, failureSummary, turnFailed } from './turnFailure'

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

it('recognizes live and saved API flags and displays one localized cause and HTTP status', () => {
  const message = { model: '<synthetic>', content: 'API Error: 400 Invalid model' }
  const live = { type: 'assistant', is_api_error_message: true, api_error_status: 400, message }
  const saved = { type: 'assistant', isApiErrorMessage: true, apiErrorStatus: 400, message }
  const receipt = { type: 'result', subtype: 'success', is_error: true, result: raw }
  for (const event of [live, saved, receipt]) {
    expect(turnFailed(event)).toBe(true)
    expect(failureDetail(event)).toBe('HTTP 400 · Invalid model')
  }
  expect(new Feed().display([prompt, live, receipt], false)).toMatchObject([
    { kind: 'user' },
    { kind: 'notice', text: 'HTTP 400 · Invalid model' },
  ])
  expect(failureSummary(failureDetail(live), '', 'zh')).toEqual({
    title: '请求无效',
    status: '400',
    detail: 'Invalid model',
  })
  expect(failureSummary('HTTP 429 · Rate limited', '', 'en').detail).toBe('')
  expect(failureSummary('HTTP 502 · Bad Gateway.', '', 'zh')).toEqual({
    title: '网关错误',
    status: '502',
    detail: '',
  })
  expect(failureDetail({ error: raw + ' (request id: xyz)' })).toBe('HTTP 400 · Invalid model')
  expect(failureDetail({ error: 'API Error: 502 <html>private gateway</html>' })).toBe('HTTP 502')
  expect(failureDetail({ error: 'API Error: 403 {"secret":"private"' })).toBe('HTTP 403')
  expect(turnFailed({ type: 'assistant', message: { content: 'API Error: 400 example' } })).toBe(false)
  expect(turnFailed({ type: 'system', subtype: 'api_retry', error_status: 429 })).toBe(false)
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

it('offers retry without filling the composer, draining the queue or reacting to child errors', async () => {
  const app = await chat()
  app.queue = [{ text: 'Next', files: [] }]
  app.consume({ ...failed, parent_tool_use_id: 'child' })
  expect(app.busy).toBe(true)
  app.consume(error)
  app.consume({ type: 'result', subtype: 'success', result: raw })
  expect(app.busy).toBe(false)
  expect(app.draft).toEqual({ text: '', files: [] })
  expect(app.queue).toEqual([{ text: 'Next', files: [] }])
  expect(app.canRetry).toBe(true)
  expect(app.error).toBe('')
  expect(new Feed().display(app.events, false)).toMatchObject([
    { kind: 'user' },
    { kind: 'notice', error: true, text: 'HTTP 400 · Invalid model' },
  ])
  app.consume({ ...failed, result: raw })
  expect(app.canRetry).toBe(true)
  expect(app.queue).toHaveLength(1)
})

it('replaces only the failed prompt once and preserves a new draft, attachments and queue', async () => {
  const app = await chat()
  app.consume({ type: 'result', result: 'First answer' })
  const data = 'data:image/png;base64,AQID'
  await app.turn({ text: 'Inspect [Image #1] please', files: [{ name: 'old.png', data }] })
  const original = app.events.at(-1)
  const draft = { text: 'New draft', files: [{ name: 'draft.png', data }] }
  app.draft = structuredClone(draft)
  app.queue = [{ text: 'Queued separately', files: [] }]
  app.consume({ ...failed, user_message_uuid: original.uuid, result: raw })
  let resolve!: (value: unknown) => void
  const rewind = vi
    .mocked(app.control)
    .mockClear()
    .mockReturnValueOnce(new Promise((r) => (resolve = r)))
  const sending = app.retryFailed()
  await app.retryFailed()
  await app.submit()
  expect(rewind).toHaveBeenCalledExactlyOnceWith({
    subtype: 'rewind_conversation',
    target_message_uuid: original.uuid,
  })
  expect(app.events.at(-1)?.is_error).toBe(true)
  expect(app.draft).toEqual(draft)
  resolve({ rewound: true, prefillText: 'text without the attachment' })
  await sending
  const sent = app.events.at(-1)
  expect(sent.uuid).not.toBe(original.uuid)
  expect(sent.message).toEqual(original.message)
  expect(app.checkpoints).toHaveLength(2)
  expect(app.events.map((e) => e.type)).toEqual(['user', 'result', 'user'])
  expect(app.canRetry).toBe(false)
  expect(app.draft).toEqual(draft)
  expect(app.queue.map((p) => p.text)).toEqual(['Queued separately'])
  app.consume({ ...failed, user_message_uuid: sent.uuid })
  expect(app.canRetry).toBe(true)
  expect(app.draft).toEqual(draft)
  expect(app.queue).toHaveLength(1)
})

it('keeps the original request available when the CLI refuses to rewind', async () => {
  const app = await chat()
  app.consume(failed)
  const events = app.events
  vi.mocked(app.control).mockResolvedValueOnce({ rewound: false, reason: 'turn_running' })
  await app.retryFailed()
  expect(app.events).toBe(events)
  expect(app.canRetry).toBe(true)
  expect(app.draft.text).toBe('')
  expect(app.error).toContain('Wait')
  await app.turn({ text: 'Something else', files: [] })
  app.consume({ type: 'result', result: 'OK' })
  expect(app.canRetry).toBe(false)
})

it('keeps failed side questions out of the draft and the history sent to the CLI', async () => {
  const app = await chat()
  app.caps = { capabilities: ['side_question_message_v1'] }
  const control = vi.mocked(app.control).mockRejectedValueOnce(raw)
  app.askSide('Question')
  app.sideDraft = 'A different question'
  await vi.waitFor(() => expect(app.sideFailed).toBe('Question'))
  expect(app.sideError).toBe('HTTP 400 · Invalid model')
  expect(app.sideDraft).toBe('A different question')
  control.mockResolvedValueOnce({ response: 'Answer' })
  app.retrySide()
  app.retrySide()
  await vi.waitFor(() => expect(app.sideHistory).toEqual([{ question: 'Question', response: 'Answer' }]))
  expect(app.sideFailed).toBe('')
  expect(app.sideDraft).toBe('A different question')
  expect(control.mock.calls.filter(([r]) => r.subtype === 'side_question')).toHaveLength(2)
})

it('rejects synthetic side replies but keeps a real answer discussing the same error', async () => {
  const app = await chat()
  app.consume({ type: 'result', result: 'OK' })
  app.caps = { capabilities: ['side_question_message_v1'] }
  const response = '(API error: 400 Bad test data)'
  const control = vi.mocked(app.control).mockClear().mockResolvedValueOnce({ response, synthetic: true })
  app.askSide('Question')
  await vi.waitFor(() => expect(app.sideFailed).toBe('Question'))
  expect(app.sideError).toBe('HTTP 400 · Bad test data')
  expect(app.sideHistory).toEqual([])
  expect(app.sideDraft).toBe('')
  app.sideDraft = 'Keep this'
  control.mockResolvedValueOnce({ response, synthetic: false })
  app.retrySide()
  await vi.waitFor(() => expect(app.sideHistory).toEqual([{ question: 'Question', response }]))
  expect(control.mock.calls[1][0]).toEqual({
    subtype: 'side_question',
    question: 'Question',
    history: [],
  })
  expect(app.sideDraft).toBe('Keep this')
})

it('shows a disconnected side question only in the side chat', async () => {
  const app = await chat()
  app.consume({ type: 'result', result: 'OK' })
  const events = app.events
  app.caps = { capabilities: ['side_question_message_v1'] }
  vi.mocked(app.control).mockReturnValueOnce(new Promise(() => {}))
  app.askSide('Question')
  app.sideDraft = 'Keep this'
  app.consume({ type: 'ccg_exit', error: 'API error: 503' })
  expect(app.sideError).toBe('HTTP 503')
  expect(app.sideFailed).toBe('Question')
  expect(app.sideDraft).toBe('Keep this')
  expect(app.events).toBe(events)
  expect(app.error).toBe('')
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
