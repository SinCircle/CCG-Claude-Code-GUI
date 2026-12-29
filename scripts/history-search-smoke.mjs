// Headless Edge. Count real sidebar requests and observe the result list through navigation.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
const server = await createServer({
  cacheDir: '.qa/history-search-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1200, height: 640 } })
  page.setDefaultTimeout(12000)
  const url = server.resolvedUrls.local[0]
  await page.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()))
  await page.goto(url)
  await page.locator('.layout:not(.invisible)').waitFor()
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const sessions = Array.from({ length: 46 }, (_, i) => ({
      id: 'session-' + i,
      title: 'Weekly progress ' + i,
      cwd: 'D:/sample',
      updated: Date.now() - i * 1000,
    }))
    const text = (id) =>
      'This text comes before the matching keyword ' + id + ' and should not wrap. '.repeat(4)
    window.requests = []
    window.__TAURI_INTERNALS__ = {
      invoke: async (name, args) => {
        if (name === 'list_sessions') return sessions
        if (name === 'read_session')
          return [
            { type: 'user', uuid: 'question', message: { content: 'Show report' } },
            { type: 'assistant', message: { content: text(args.id) } },
          ]
        if (name === 'search_messages') {
          window.requests.push(args)
          return Object.fromEntries(args.ids.map((id) => [id, [{ snippet: text(id) }]]))
        }
      },
    }
    ui.app.historyOpen = true
    await ui.app.refresh()
  })
  const history = page.locator('.history')
  const handle = history.locator('.history-resize')
  const field = history.locator('.searchbox input')
  const list = history.locator('.items')
  const width = () => history.evaluate((e) => e.offsetWidth)
  const stable = () =>
    page.waitForFunction(
      () =>
        !document
          .getAnimations()
          .some(
            (a) =>
              a instanceof CSSTransition &&
              ['width', 'padding-inline-start', 'padding-left', 'translate'].includes(
                a.transitionProperty,
              ),
          ),
    )
  const drag = async (dx) => {
    const box = await handle.boundingBox()
    const x = box.x + box.width / 2,
      y = box.y + 60
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 6 })
    await page.mouse.up()
    await stable()
  }
  await history.locator('[data-session-id="session-0"]').waitFor()
  await stable()
  assert.equal(await width(), 296)
  await drag(50)
  assert.equal(await width(), 346)
  await field.fill('keyword')
  await history.locator('.snippet mark').nth(29).waitFor()
  await history.locator('button.more').click()
  await history.locator('.snippet mark').nth(45).waitFor()
  await stable()
  assert.ok((await width()) >= 440)
  await drag(-42)
  assert.equal(await width(), 400)
  await page.waitForFunction(
    () =>
      Math.abs(
        document.querySelector('.left-actions').getBoundingClientRect().right -
          document.querySelector('.workspace').getBoundingClientRect().left,
      ) < 1,
  )
  assert.ok(
    await history
      .locator('.snippet')
      .evaluateAll((lines) =>
        lines.every((l) => l.offsetHeight <= 18 && l.scrollWidth === l.clientWidth),
      ),
  )
  const chosen = history.locator('[data-session-id="session-37"]')
  await chosen.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  const offset = await list.evaluate((e) => e.scrollTop)
  assert.ok(offset > 0)
  await page.evaluate(() => {
    window.refreshed = false
    new MutationObserver((records) => {
      for (const r of records) {
        if (
          [...r.removedNodes, ...r.addedNodes].some(
            (n) => n.matches?.('.search-status, .snippet, .session') || n.querySelector?.('.snippet'),
          )
        )
          window.refreshed = true
      }
    }).observe(document.querySelector('.history'), { childList: true, subtree: true })
  })
  for (const id of [37, 38, 37]) {
    await history.locator('[data-session-id="session-' + id + '"]').click()
    await page
      .locator('.thread .find-target')
      .filter({ hasText: 'keyword session-' + id + ' ' })
      .waitFor()
    await page.waitForTimeout(240)
    assert.equal(await list.evaluate((e) => e.scrollTop), offset)
    assert.equal(
      await history.locator('.session .main').nth(id).getAttribute('data-session-id'),
      'session-' + id,
    )
    assert.equal(await page.evaluate(() => window.refreshed), false)
    assert.equal(await page.evaluate(() => window.requests.length), 2)
    assert.equal(await width(), 400)
  }
  await page.screenshot({ path: '.qa/search-layout/navigated.png' })
  await field.fill('')
  await stable()
  assert.equal(await width(), 346)
  await handle.press('ArrowLeft')
  await stable()
  assert.equal(await width(), 322)
  await handle.dblclick()
  await stable()
  assert.equal(await width(), 296)
  await page.setViewportSize({ width: 500, height: 640 })
  await field.fill('keyword')
  await stable()
  assert.equal(await width(), 400)
  await drag(75)
  assert.equal(await width(), 452)
  await handle.dblclick()
  await stable()
  assert.equal(await width(), 340)
  await page.screenshot({ path: '.qa/search-layout/drawer.png' })
  console.log(
    '46 sessions, two batches, three jumps beyond the first page, no refresh; resize, reset and drawer passed.',
  )
} finally {
  await browser?.close()
  await server.close()
}
