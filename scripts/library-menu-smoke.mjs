// Headless Edge. Exercise the menu up to the native Save As boundary.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
const server = await createServer({
  cacheDir: '.qa/history-menu-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({
    reducedMotion: 'no-preference',
    deviceScaleFactor: 1.5,
    locale: 'en-US',
    viewport: { width: 870, height: 680 },
  })
  page.setDefaultTimeout(12000)
  const url = server.resolvedUrls.local[0]
  await page.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()))
  await page.goto(url)
  await page.locator('.layout:not(.invisible)').waitFor()
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const row = { id: 'session-77', cwd: 'D:/example', title: 'Review menu', updated: Date.now() }
    const stamp = (i) => new Date(1760000000000 + i * 1000).toISOString()
    const events = [
      {
        type: 'user',
        uuid: 'question',
        message: { role: 'user', content: 'Run tests' },
        timestamp: stamp(0),
      },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: 'export.ts' } },
            { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'npm test' } },
          ],
        },
        timestamp: stamp(1),
      },
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'e', content: 'Edited export.ts' },
            { type: 'tool_result', tool_use_id: 't', content: 'Tests  12 passed (12)' },
          ],
        },
        timestamp: stamp(3),
      },
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Checked the report.' }] },
        timestamp: stamp(5),
      },
      {
        type: 'result',
        subtype: 'success',
        result: 'Checked the report.',
        num_turns: 1,
        duration_ms: 5000,
      },
    ]
    window.__TAURI_INTERNALS__ = {
      invoke: async (name, args) => {
        if (name === 'list_sessions') return [row]
        if (name === 'read_session') return events
        if (name === 'export_chat') {
          window.saved = args
          return true
        }
        if (name === 'search_messages') return {}
      },
    }
    const app = ui.app
    app.view = 'chat'
    app.cwd = row.cwd
    app.id = row.id
    app.title = row.title
    app.status = 'ready'
    app.events = events
    app.historyOpen = true
    await app.refresh()
  })
  const item = page.locator('.history .main[data-session-id="session-77"]')
  // Sample both ends of the popup from first paint, including the first
  // time its icons are mounted and a later opening at a different anchor.
  for (const anchor of [item, page.locator('.composer textarea'), item]) {
    await page.evaluate(() => {
      window.iconFrames = []
      const sample = () => {
        const icons = document.querySelectorAll('.context-menu svg')
        if (icons.length) {
          window.iconFrames.push(
            [icons[0], icons[icons.length - 1]].flatMap((icon) => {
              const { x, y, width, height } = icon.getBoundingClientRect()
              return [x, y, width, height]
            }),
          )
        }
        if (window.iconFrames.length < 24) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await anchor.click({ button: 'right' })
    await page.waitForFunction(() => window.iconFrames.length === 24)
    const frames = await page.evaluate(() => window.iconFrames)
    assert.ok(frames[0][2] > 0)
    for (const frame of frames) assert.deepEqual(frame, frames[0])
    await page.keyboard.press('Escape')
    await page.locator('.context-menu').waitFor({ state: 'detached' })
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await item.click({ button: 'right' })
  await page.locator('[data-action="export"]').click()
  await page.waitForFunction(() => !!window.saved)
  const { title, markdown } = await page.evaluate(() => window.saved)
  assert.equal(title, 'Review menu')
  assert.match(markdown, /## You\s+Run tests/)
  assert.match(markdown, /## Claude\s+Checked the report./)
  assert.doesNotMatch(markdown, /tool_use|npm test|12 passed/)
  const test = page.locator('.test-toggle')
  assert.match(await test.innerText(), /12 passed/)
  const spacing = () =>
    page.locator('.process').evaluate((row) => {
      const at = (selector) => row.querySelector(selector).getBoundingClientRect()
      const time = at(':scope > .summary .label')
      const changes = at('.review-toggle > svg')
      const tests = at('.test-toggle > svg')
      return [
        changes.left - time.right,
        tests.left - at('.review-toggle span:not(.arrow)').right,
        changes.top - tests.top,
      ]
    })
  const closed = await spacing()
  assert.ok(closed[0] >= 12 && closed[0] <= 18)
  assert.equal(closed[0], closed[1])
  assert.equal(closed[2], 0)
  assert.equal(await page.locator('.review-tools .arrow').count(), 0)
  assert.equal(await page.locator('.process > button.review-tools').count(), 1)
  await test.click()
  await page.locator('#view-review .test-result pre').filter({ hasText: '12 passed' }).waitFor()
  assert.equal(await page.locator('.thread .review-panel').count(), 0)
  await page.locator('.review-toggle').click()
  assert.equal(await page.locator('#tab-review').count(), 1)
  assert.deepEqual(await spacing(), closed)
  assert.equal(await test.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  await page.locator('.process > .summary').click()
  assert.equal(await page.locator('#view-review .test-result').isVisible(), true)
  await page.locator('[data-close="review"]').click()
  await page.locator('.test-result').waitFor({ state: 'detached' })
  console.log('English Markdown payload, real menu and command evidence OK')
} finally {
  await browser?.close()
  await server.close()
}
