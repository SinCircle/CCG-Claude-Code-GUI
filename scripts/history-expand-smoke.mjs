// Headless Edge. Exercise long session lists and nested project disclosures.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
const server = await createServer({
  cacheDir: '.qa/history-expand-vite',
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
    viewport: { width: 1280, height: 680 },
  })
  page.setDefaultTimeout(12000)
  const url = server.resolvedUrls.local[0]
  await page.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()))
  await page.goto(url)
  await page.locator('.layout:not(.invisible)').waitFor()
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const now = Date.now()
    const rows = Array.from({ length: 36 }, (_, i) =>
      Array.from({ length: i === 0 || i === 30 ? 96 : 1 }, (_, j) => ({
        id: 'row-' + i + '-' + j,
        cwd: 'D:/example/project-' + i,
        title: 'Conversation ' + i + '-' + j,
        updated: now - i * 100000 - j * 1000,
      })),
    ).flat()
    window.__TAURI_INTERNALS__ = { invoke: async (name) => (name === 'list_sessions' ? rows : []) }
    Object.assign(ui.app, { view: 'chat', cwd: rows[0].cwd, id: rows[0].id, historyOpen: true })
    await ui.app.refresh()
  })
  const list = page.locator('.history .items')
  const group = (i) =>
    list.locator('.project-group').filter({ has: page.locator('.folder[title$="/project-' + i + '"]') })
  const toggle = (i) => group(i).locator('button.more')
  const outer = list.locator('[data-older="projects"]')
  const rect = (el) =>
    el.evaluate((node) => {
      const box = node.getBoundingClientRect()
      return {
        y: Math.round(box.y),
        h: Math.round(box.height),
        reachable: node.contains(document.elementFromPoint(box.left + 40, box.top + box.height / 2)),
      }
    })
  const check = async (button, y) => {
    const pos = await rect(button)
    assert.equal(pos.y, y)
    assert.ok(pos.reachable)
  }
  const expand = async (button) => {
    await button.scrollIntoViewIfNeeded()
    const { y } = await rect(button)
    await button.click()
    await page.waitForTimeout(250)
    assert.equal(await button.getAttribute('aria-expanded'), 'true')
    await check(button, y)
  }
  await toggle(0).waitFor()
  const top = (await rect(list)).y
  const height = (await rect(toggle(0))).h
  await expand(toggle(0))
  await group(0).locator('[data-session-id="row-0-35"]').scrollIntoViewIfNeeded()
  await group(0).locator('[data-session-id="row-0-64"]').waitFor()
  await check(toggle(0), top)
  await toggle(0).click()
  await group(0).locator('[data-session-id="row-0-35"]').waitFor({ state: 'detached' })
  assert.equal(await group(0).locator('.session').count(), 6)
  assert.ok((await rect(toggle(0))).reachable)
  await expand(outer)
  await expand(toggle(30))
  await group(30).locator('[data-session-id="row-30-28"]').scrollIntoViewIfNeeded()
  await check(outer, top)
  await check(toggle(30), top + height)
  await toggle(30).click()
  await group(30).locator('[data-session-id="row-30-28"]').waitFor({ state: 'detached' })
  assert.ok((await rect(outer)).reachable)
  await outer.click()
  await group(30).waitFor({ state: 'detached' })
  assert.ok((await rect(outer)).reachable)
  console.log('Long lists, incremental loading, nested controls and collapse OK')
} finally {
  await browser?.close()
  await server.close()
}
