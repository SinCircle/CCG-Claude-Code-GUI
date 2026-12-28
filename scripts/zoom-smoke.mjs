// Windows: node scripts/zoom-smoke.mjs release/ccg.exe
// Isolated WebView2 profile, temporary CLI history and local preview files.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

// CDP key events can bypass WebView2's browser accelerators. Also check the
// native setting that Wry uses for IsZoomControlEnabled and IsPinchZoomEnabled.
const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))
assert.equal(config.app.windows.find((w) => w.label === 'main')?.zoomHotkeysEnabled, false)

function fixtures(cwd, profile) {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const dir = join(dirname(cwd), '.claude', 'projects', 'ccg-test-fixtures')
  assert.equal(realpathSync.native(dir), dir)
  const sessionId = randomUUID()
  const timestamp = new Date(Date.now() - 60000).toISOString()
  const user = {
    sessionId,
    timestamp,
    cwd,
    type: 'user',
    uuid: randomUUID(),
    parentUuid: null,
    message: { role: 'user', content: 'Zoom controls' },
  }
  const response = {
    sessionId,
    timestamp,
    cwd,
    type: 'assistant',
    uuid: randomUUID(),
    parentUuid: user.uuid,
    message: {
      id: 'msg_' + randomUUID(),
      role: 'assistant',
      content: [{ type: 'text', text: '[zoom-check.pdf](zoom-check.pdf) and ![](zoom-check.png)' }],
    },
  }
  copyFileSync('src-tauri/icons/icon.png', join(cwd, 'zoom-check.png'))
  // A single blank PDF page makes it easy to compare canvas widths at 100% and 125%.
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 280] /Resources << >> >>',
  ]
  let pdf = '%PDF-1.4\n'
  let xref = 'xref\n0 4\n0000000000 65535 f \n'
  for (const [index, body] of objects.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += index + 1 + ' 0 obj\n' + body + '\nendobj\n'
  }
  pdf += xref + 'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
  writeFileSync(join(cwd, 'zoom-check.pdf'), pdf, { flag: 'wx' })
  writeFileSync(
    join(dir, sessionId + '.jsonl'),
    [user, response].map((row) => JSON.stringify(row)).join('\n') + '\n',
    { flag: 'wx' },
  )
  return sessionId
}

await desktopSmoke(async ({ page, cwd, profile }) => {
  const session = fixtures(cwd, profile)
  const input = page.locator('.composer textarea')
  await input.waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  const cdp = await page.context().newCDPSession(page)
  // Browser zoom changes the layout viewport and DPR. Pinch zoom changes
  // only the visual viewport, then allows panning across the app surface.
  const start = await page.evaluate(async () => {
    const dpi = await window.__TAURI_INTERNALS__.invoke('plugin:window|scale_factor', { label: 'main' })
    const trace = (window.zoomTrace = { events: [], touch: 0 })
    addEventListener(
      'touchstart',
      (event) => {
        trace.touch = Math.max(trace.touch, event.touches.length)
      },
      { capture: true, passive: true },
    )
    function frame() {
      const view = window.visualViewport
      const current = [
        innerWidth,
        innerHeight,
        devicePixelRatio,
        view.scale,
        view.offsetLeft,
        view.offsetTop,
        scrollX,
        scrollY,
      ]
      if (trace.events.at(-1)?.some((n, i) => n !== current[i]) ?? true) trace.events.push(current)
      trace.timer = requestAnimationFrame(frame)
    }
    frame()
    return { dpi, metrics: trace.events[0] }
  })
  const [width, height, dpr, ...view] = start.metrics
  assert.ok(Math.abs(start.dpi - dpr) < 0.01, 'Browser zoom is not 100% at the current Windows DPI')
  assert.deepEqual(view, [1, 0, 0, 0, 0])
  const check = async (stage) => {
    const trace = await page.evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame)
      return window.zoomTrace.events
    })
    assert.deepEqual(trace, [start.metrics], 'Browser zoom or panning changed during ' + stage)
    console.log(stage, 'ok')
  }

  await input.focus()
  for (const key of [
    'Equal',
    'Shift+Equal',
    'Minus',
    'Digit0',
    'NumpadAdd',
    'NumpadSubtract',
    'Numpad0',
  ]) {
    await page.keyboard.press('Control+' + key)
    await check('Ctrl+' + key)
  }
  const x = Math.round(width / 2)
  const y = Math.round(height / 2)
  await page.mouse.move(x, y)
  await page.keyboard.down('Control')
  try {
    for (const delta of [-240, 240]) {
      await page.mouse.wheel(0, delta)
      await check('Ctrl+wheel ' + delta)
    }
  } finally {
    await page.keyboard.up('Control')
  }

  // Inject real touch points through Chromium's input pipeline rather than
  // emulating page scale, which bypasses the user's gesture settings.
  const touch = (type, ...positions) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: positions.map((dx, id) => ({ id, x: x + dx, y })),
    })
  await touch('touchStart', -36, 36)
  for (let i = 1; i <= 10; i++) await touch('touchMove', -36 - i * 7, 36 + i * 7)
  await touch('touchEnd')
  await check('Pinch')
  await touch('touchStart', 72)
  for (let i = 1; i <= 12; i++) await touch('touchMove', 72 - 12 * i)
  await touch('touchEnd')
  await check('Pan after pinch')
  assert.equal(
    await page.evaluate(() => window.zoomTrace.touch),
    2,
    'No two-finger input reached the page',
  )

  const history = page.locator('.history')
  if (!(await history.isVisible())) await page.keyboard.press('Control+h')
  await history.locator('.heading button[title="Refresh"], .heading button[title="刷新"]').click()
  await history.locator('[data-session-id="' + session + '"]').click()
  if (await history.isVisible()) await page.keyboard.press('Control+h')

  await page.locator('.thread .inline-image[data-zoomable]').click()
  const viewer = page.locator('dialog.image-viewer[open]')
  const img = viewer.locator('img')
  await img.evaluate((el) => el.decode())
  const before = await img.boundingBox()
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
  await page.mouse.wheel(0, -360)
  await viewer.locator('img.large').waitFor()
  assert.ok((await img.boundingBox()).width > before.width * 1.5)
  await page.keyboard.press('0')
  await viewer.locator('img.large').waitFor({ state: 'detached' })
  await page.keyboard.press('Equal')
  await viewer.locator('img.large').waitFor()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'hidden' })
  await check('Image zoom')

  await page.locator('.thread .file-link').filter({ hasText: 'zoom-check.pdf' }).click()
  const canvas = page.locator('[id^="view-document-"]:not([hidden]) .sheet canvas')
  const original = await canvas.evaluate((el) => el.width)
  const controls = page.locator('[id^="view-document-"]:not([hidden]) .pages')
  await controls.locator('button').last().click()
  await controls.getByText('125%', { exact: true }).waitFor()
  await page.waitForFunction(
    (w) => document.querySelector('[id^="view-document-"]:not([hidden]) .sheet canvas')?.width > w * 1.2,
    original,
  )
  await controls.getByText('125%', { exact: true }).click()
  await controls.getByText('100%', { exact: true }).waitFor()
  await check('PDF zoom and fit')
  await page.evaluate(() => cancelAnimationFrame(window.zoomTrace.timer))
  await cdp.detach()
  console.log('PASS: page zoom 100% at OS scale', start.dpi)
})
