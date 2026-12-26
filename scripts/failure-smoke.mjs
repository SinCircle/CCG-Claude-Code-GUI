// Headless Edge, local UI and simulated CLI only. No desktop or clipboard access.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/failure-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 1080, height: 720 },
    reducedMotion: process.argv.includes('--motion') ? 'no-preference' : 'reduce',
  })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.goto(base)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = (window.app = ui.app)
    app.historyOpen = false
    app.view = 'chat'
    app.status = 'ready'
    app.theme = 'light'
    app.lang = 'zh'
    app.cwd = 'D:/example'
    window.sends = []
    window.rewinds = []
    app.send = async (m) => sends.push(m)
    app.control = async (m) => {
      if (m.subtype === 'rewind_conversation') {
        rewinds.push(m.target_message_uuid)
        return { rewound: true }
      }
      if (m.subtype === 'side_question') {
        if (!window.sideAttempt) {
          window.sideAttempt = true
          return { response: '(API error: 503 Service temporarily unavailable)', synthetic: true }
        }
        return { response: '侧聊已恢复。' }
      }
      return {}
    }
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => (window.copied = text) },
    })
    window.failRequest = (status, reason) => {
      const id = sends.at(-1).uuid
      const params = { user_message_uuid: id, user_message_uuids: [id], api_error_status: status }
      const result =
        'API Error: ' +
        status +
        ' ' +
        JSON.stringify({
          error: { message: reason },
          request: { key: 'private-request-body' },
        })
      app.consume({
        ...params,
        type: 'assistant',
        is_api_error_message: true,
        message: { model: '<synthetic>', content: [{ type: 'text', text: result }] },
      })
      app.consume({
        ...params,
        type: 'result',
        subtype: 'success',
        is_error: true,
        result,
        queued_turn_count: 0,
      })
    }
    await app.turn({ text: '看看实验报告里还缺什么。', files: [] })
    const id = sends.pop().uuid
    app.consume({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'D:/example/实验报告.md' } },
        ],
      },
    })
    app.consume({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: '数据记录' }] },
    })
    const result = '数据表已经齐了。结论里还需要补充误差来源，以及它们对测量结果的影响。'
    app.consume({ type: 'assistant', message: { content: [{ type: 'text', text: result }] } })
    app.consume({ type: 'result', result, duration_ms: 4100, user_message_uuid: id })
    await app.turn({ text: '帮我补上误差分析。', files: [] })
    app.consume({ type: 'system', subtype: 'api_retry', attempt: 2, error_status: 429 })
  })
  const editor = page.locator('.composer textarea')
  const failure = page.locator('.thread .notice.error')
  const retry = failure.locator('.retry')
  const draft = '另外，保留原来的排版。'
  await page.locator('.thread .status').filter({ hasText: '429' }).waitFor()
  assert.equal(await retry.count(), 0)
  await editor.fill(draft)
  await page.evaluate(() => failRequest(429, 'Rate limit exceeded. Please try again in 30 seconds.'))
  await retry.waitFor()
  assert.equal(await failure.count(), 1)
  assert.equal(await failure.locator('strong').innerText(), '请求过于频繁')
  assert.equal(await failure.locator('.status-code').innerText(), 'HTTP 429')
  assert.equal(await editor.inputValue(), draft)
  assert.equal(await page.locator('.queue-slot').count(), 0)
  assert.doesNotMatch(await failure.innerText(), /private-request-body|API Error|正在重试/)
  const checkBounds = async (notice) => {
    assert.ok(
      await notice.evaluate((el) => {
        const action = el.querySelector('.retry').getBoundingClientRect()
        const box = el.getBoundingClientRect()
        const input =
          el.closest('.side-chat')?.querySelector('.entry') || document.querySelector('.dock')
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          action.right <= box.right + 1 &&
          box.bottom < input.getBoundingClientRect().top
        )
      }),
    )
  }
  await checkBounds(failure)
  await page.mouse.move(1, 1)
  await page.screenshot({ path: '.qa/api-error-light.png' })
  const bounds = await page.locator('.thread .timeline').boundingBox()
  await page.screenshot({
    path: '.qa/api-error-context.png',
    clip: {
      x: bounds.x - 36,
      y: bounds.y - 12,
      width: bounds.width + 72,
      height: bounds.height + 36,
    },
  })
  assert.equal(
    await failure.locator('.copy').evaluate((el) => getComputedStyle(el).pointerEvents),
    'none',
  )
  await failure.hover()
  await failure.locator('button[data-copy]').click()
  assert.equal(
    await page.evaluate(() => window.copied),
    'HTTP 429 · Rate limit exceeded. Please try again in 30 seconds.',
  )
  await retry.evaluate((el) => {
    el.click()
    el.click()
  })
  await page.waitForFunction(() => sends.length === 2 && app.busy)
  assert.equal(await failure.count(), 0)
  assert.equal(await editor.inputValue(), draft)
  assert.equal(await page.locator('.thread article.user').count(), 2)
  const { sends, rewinds } = await page.evaluate(() => ({
    sends: window.sends,
    rewinds: window.rewinds,
  }))
  assert.deepEqual(rewinds, [sends[0].uuid])
  assert.deepEqual(sends[1].message, sends[0].message)
  assert.notEqual(sends[0].uuid, sends[1].uuid)
  await page.setViewportSize({ width: 500, height: 600 })
  await page.evaluate(() => {
    app.theme = 'dark'
    failRequest(
      502,
      '上游服务暂时没有响应。请稍后再试。\n请求在建立连接时超时，网关没有收到有效响应。\nAuthorization: Bearer do-not-copy',
    )
  })
  const toggle = failure.locator('.toggle')
  await toggle.waitFor()
  await checkBounds(failure)
  await page.screenshot({ path: '.qa/api-error-narrow.png' })
  const height = (await failure.boundingBox()).height
  await toggle.click()
  assert.ok((await failure.boundingBox()).height > height)
  assert.doesNotMatch(await failure.innerText(), /do-not-copy|private-request-body/)
  await failure.locator('[data-copy]').click()
  assert.match(await page.evaluate(() => window.copied), /Bearer •••/)
  await toggle.click()
  await retry.focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.sends.length === 3)
  await page.evaluate(() =>
    app.consume({
      type: 'result',
      result: '检查完成。',
      user_message_uuid: window.sends.at(-1).uuid,
    }),
  )
  assert.equal(await editor.inputValue(), draft)
  assert.equal(await failure.count(), 0)
  await page.setViewportSize({ width: 1180, height: 720 })
  await page.evaluate(() => {
    app.caps = { capabilities: ['side_question_message_v1'] }
    app.askSide('这段话可以再简短一点吗？')
  })
  const side = page.locator('.side-chat')
  const sideRetry = side.locator('.retry')
  await sideRetry.waitFor()
  assert.equal(await side.locator('textarea').inputValue(), '')
  await side.locator('textarea').fill('另一条问题')
  await checkBounds(side.locator('.notice.error'))
  await page.screenshot({ path: '.qa/api-error-side.png' })
  await side.locator('.notice.error').hover()
  await side.locator('.notice.error [data-copy]').click()
  assert.match(await page.evaluate(() => window.copied), /HTTP 503/)
  await sideRetry.click()
  await side.locator('.answer').filter({ hasText: '侧聊已恢复' }).waitFor()
  assert.equal(await side.locator('textarea').inputValue(), '另一条问题')
  assert.equal(await editor.inputValue(), draft)
  assert.equal(await side.locator('.question').count(), 1)
  await page.evaluate(async () => {
    await app.turn({ text: '修订报告', files: [] })
    app.consume({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'write',
            name: 'Write',
            input: { file_path: 'report.md', content: 'update' },
          },
        ],
      },
    })
    app.consume({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'write', content: 'OK' }] },
    })
    failRequest(503, 'Service unavailable.')
  })
  await retry.waitFor()
  assert.match(await failure.innerText(), /已执行的操作不会撤销/)
  assert.equal(await failure.locator('.detail').count(), 0)
  await page.evaluate(async () => {
    await app.turn({ text: '换一个问题', files: [] })
    app.consume({ type: 'result', result: 'OK', user_message_uuid: window.sends.at(-1).uuid })
  })
  assert.equal(await retry.count(), 0)
  assert.equal(await editor.inputValue(), draft)
  assert.deepEqual(errors, [])
  console.log('API error layout, copy, draft, double click, retry, keyboard and side chat passed')
} finally {
  await browser?.close()
  await server.close()
}
