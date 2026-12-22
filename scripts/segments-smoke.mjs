// Windows · node scripts/segments-smoke.mjs
// Measure the shared indicator in the actual toolbar, sidebar and settings page.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/segments-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1240, height: 740 },
    reducedMotion: 'no-preference',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.goto(base)
  page.setDefaultTimeout(5000)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = ui.app
    app.view = 'chat'
    app.status = 'ready'
    app.historyOpen = true
    app.cwd = 'D:/Notes'
    app.setLang('en')
    app.models = [{ value: 'test', displayName: 'Test', supportsEffort: true }]
    app.model = 'test'
    app.effort = 'max'
    app.configure = async (key, value) => {
      app[key] = value
    }
  })

  // Read on mount while the popup itself is still animating.
  async function checkInitial(group) {
    await group.waitFor({ state: 'attached' })
    const position = await group.evaluate((g) => {
      const thumb = g.querySelector('.thumb')
      const selected = g.querySelector('[aria-pressed=true]')
      const matrix = new DOMMatrixReadOnly(getComputedStyle(thumb).transform)
      return {
        label: g.ariaLabel,
        aligned:
          matrix.m41 === selected.offsetLeft &&
          matrix.m42 === selected.offsetTop &&
          thumb.offsetWidth === selected.offsetWidth &&
          thumb.offsetHeight === selected.offsetHeight,
        animations: thumb.getAnimations().length,
      }
    })
    assert.ok(position.aligned && !position.animations, JSON.stringify(position))
  }

  async function switchOption(group, reduced = false) {
    const result = await group.evaluate(async (g) => {
      const thumb = g.querySelector('.thumb')
      const buttons = [...g.querySelectorAll('button')]
      const target = buttons[0].ariaPressed === 'true' ? buttons.at(-1) : buttons[0]
      const frame = () => new Promise(requestAnimationFrame)
      const x = () => new DOMMatrixReadOnly(getComputedStyle(thumb).transform).m41
      await frame()
      await frame()
      const start = x()
      target.click()
      const samples = []
      for (let n = 0; n < 60; n++) {
        await frame()
        samples.push(x())
        if (target.ariaPressed === 'true' && !thumb.getAnimations().length) break
      }
      const end = target.offsetLeft
      return {
        label: g.ariaLabel,
        pressed: target.ariaPressed,
        moving: samples.some((v) => v > Math.min(start, end) + 0.1 && v < Math.max(start, end) - 0.1),
        dx: Math.abs(end - x()),
        dw: Math.abs(target.offsetWidth - thumb.offsetWidth),
      }
    })
    const msg = JSON.stringify(result)
    assert.equal(result.pressed, 'true', msg)
    assert.equal(result.moving, !reduced, msg)
    assert.ok(result.dx < 1 && result.dw < 1, msg)
  }
  await switchOption(page.locator('.history .modes'))
  await page.locator('.composer .model').click()
  await checkInitial(page.locator('.steps'))
  await switchOption(page.locator('.steps'))
  await page.keyboard.press('Escape')
  await page.locator('.history .settings-link').click()
  const settings = page.locator('.settings .seg')
  await settings.first().waitFor()
  assert.equal(await settings.count(), 4)
  for (let i = 0; i < 4; i++) await checkInitial(settings.nth(i))
  for (const reduced of [false, true]) {
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' })
    for (let i = 0; i < 4; i++) await switchOption(settings.nth(i), reduced)
  }
  assert.deepEqual(errors, [])
  console.log('Shared slider motion, alignment and reduced motion OK')
} finally {
  await browser?.close()
  await server.close()
}
