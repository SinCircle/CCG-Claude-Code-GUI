// Windows · node scripts/media-smoke.mjs. Edge and ffmpeg, no desktop window or speakers.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dir = '.qa/media-fixtures'
mkdirSync(dir, { recursive: true })
const samples = new Map()
for (const [file, input, opts] of [
  ['clip.mp4', 'testsrc2=size=416x234:rate=12:duration=28', ['-c:v', 'libx264', '-threads', '2']],
  ['sound.wav', 'anullsrc=r=16000:cl=mono:d=28', ['-c:a', 'pcm_s16le']],
]) {
  const path = dir + '/' + file
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', input, ...opts, path], {
    windowsHide: true,
  })
  samples.set(file, readFileSync(path))
}
const server = await createServer({
  cacheDir: '.qa/media-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
let page
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio'] })
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1060, height: 850 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (r) => {
    const url = r.request().url()
    if (!url.startsWith(base)) return r.abort()
    if (!url.startsWith(base + 'samples/')) return r.continue()
    const file = url.split('/').at(-1)
    const data = samples.get(file)
    if (!data) return r.fulfill({ body: 'invalid', contentType: 'video/mp4' })
    const start = Number(
      r
        .request()
        .headers()
        .range?.match(/bytes=(\d+)-/)?.[1] || 0,
    )
    return r.fulfill({
      status: 206,
      body: data.subarray(start),
      contentType: file.endsWith('.wav') ? 'audio/wav' : 'video/mp4',
      headers: {
        'accept-ranges': 'bytes',
        'content-range': 'bytes ' + start + '-' + (data.length - 1) + '/' + data.length,
      },
    })
  })
  await page.goto(base)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const { player } = await import('/src/lib/media.svelte.ts')
    const app = ui.app
    window.player = player
    window.ui = ui
    window.app = app
    app.view = 'chat'
    app.status = 'ready'
    app.historyOpen = false
    app.cwd = 'D:/Notes'
    app.setLang('en')
    app.draft.text = 'Keep this draft'
    const fixtures = (window.fixtures = { requests: [], leases: {}, external: [], next: 0 })
    window.__TAURI_INTERNALS__ = {
      convertFileSrc(id, protocol) {
        if (protocol !== 'ccgmedia') throw Error(protocol)
        return location.origin + '/samples/' + id + '/' + fixtures.leases[id]
      },
      invoke: async (cmd, args) => {
        if (cmd === 'prepare_media') {
          fixtures.requests.push(args)
          if (args.path === 'missing.mp4') throw 'not_found'
          if (args.inline && args.path.startsWith('C:/')) throw 'invalid_path'
          const id = String(++fixtures.next)
          fixtures.leases[id] = args.path.endsWith('.wav')
            ? 'sound.wav'
            : args.path === 'broken.mp4'
              ? 'broken.mp4'
              : 'clip.mp4'
          if (args.path === 'slow.mp4') await new Promise((resolve) => (window.releaseSlow = resolve))
          return { id, path: args.cwd + '/' + args.path }
        }
        if (cmd === 'release_media') delete fixtures.leases[args.id]
        if (cmd === 'open_document') fixtures.external.push(args.path)
        if (cmd === 'preview_document') {
          if (args.path === 'notes.md')
            return {
              kind: 'text',
              path: args.path,
              content: 'Original document\n\n![Audio](another.wav)',
            }
          const img = document.createElement('canvas')
          img.width = 100
          img.height = 70
          return { kind: 'image', path: args.cwd + '/' + args.path, content: img.toDataURL() }
        }
        if (cmd === 'list_sessions' || cmd === 'document_directories') return []
      },
    }
    const body =
      '[Image](frame.png) · [Movie](clip.mp4) · [Audio](sound.wav) · [Notes](notes.md)\n\n' +
      '![Short film](clip.mp4)\n\n![Recording](<sample sound.wav>)\n\n' +
      '[Delayed](slow.mp4) · [Missing](missing.mp4) · [Broken](broken.mp4)\n\n' +
      '![External](https://invalid.example/test.mp4) ![Parent](../outer.wav)'
    window.content = [{ type: 'assistant', message: { content: [{ type: 'text', text: body }] } }]
    app.events = window.content
  })
  const prose = page.locator('.thread .prose').first()
  const link = (name) => prose.getByRole('button', { name, exact: true })
  const cards = prose.locator('.media-card')
  const movie = cards.nth(0)
  const audio = cards.nth(1)
  const header = page.locator('header .controls.header')
  const viewer = page.locator('dialog.media-viewer[open]')
  const img = page.locator('dialog.image-viewer[open] img')
  const button = (parent, name) => parent.getByRole('button', { name, exact: true })
  const shot = async (name) => {
    if (process.env.CCG_SCREENSHOTS)
      await page.screenshot({ path: process.env.CCG_SCREENSHOTS + '/' + name + '.png' })
  }
  await audio.waitFor()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.media-card .seek')].filter((n) => n.max > 20).length === 2,
  )
  assert.equal(await cards.count(), 2)
  assert.equal(await header.count(), 0)
  assert.deepEqual(await page.evaluate(() => fixtures.requests.map((a) => a.path).sort()), [
    'clip.mp4',
    'sample sound.wav',
  ])
  await link('Image').click()
  await img.waitFor()
  assert.equal(await page.locator('[id^="tab-document-"]').count(), 0)
  await page.keyboard.press('Escape')
  await img.waitFor({ state: 'detached' })
  await link('Movie').click()
  await viewer.waitFor()
  assert.equal(await viewer.locator('video').count(), 1)
  assert.equal(await page.locator('[id^="tab-document-"]').count(), 0)
  assert.ok(await viewer.locator('video').evaluate((v) => v.paused), 'A preview must not autoplay')
  await viewer.locator('.frame').click()
  await page.waitForFunction(() => window.player.active?.time > 0.15)
  await page.keyboard.press('Escape')
  await movie.locator('video').waitFor()
  await page.waitForFunction(() => !document.querySelector('.media-card video').paused)
  await header.waitFor()
  await button(header, 'Mute').click()
  assert.equal(await movie.locator('video').evaluate((v) => v.muted), true)
  await button(header, 'Unmute').click()
  await header.locator('.seek').evaluate((el) => {
    el.value = '10'
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.waitForFunction(() => window.player.active?.time >= 10)
  await button(header, 'Full screen preview').click()
  await page.waitForFunction(() => document.querySelector('dialog video')?.currentTime >= 10)
  await page.waitForTimeout(300)
  await shot('media-full')
  await page.keyboard.press('Escape')
  await movie.locator('video').waitFor()
  await page.mouse.move(4, 100)
  await page.waitForTimeout(300)
  await shot('media-video')
  assert.ok(
    await movie
      .locator('video')
      .evaluate((v) => Math.abs(v.offsetWidth / v.offsetHeight - v.videoWidth / v.videoHeight) < 0.015),
  )
  for (const width of [500, 620, 700, 802, 1060]) {
    await page.setViewportSize({ width, height: 820 })
    const fits = await header.evaluate((el) => {
      const parent = el.closest('header')
      const last = parent.querySelector('.sys')
      const seek = el.querySelector('.seek')
      return {
        fits:
          last.getBoundingClientRect().right <= innerWidth + 1 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          parent.scrollWidth <= innerWidth + 1,
        seek: seek.offsetWidth,
      }
    })
    if (width === 500) await shot('media-narrow')
    assert.ok(fits.fits && fits.seek >= 16, JSON.stringify({ width, fits }))
  }
  await audio.locator('.play').click()
  await page.waitForFunction(() => player.active?.path.endsWith('.wav') && player.active.playing)
  assert.ok(await movie.locator('video').evaluate((v) => v.paused))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => app.setLang('zh'))
  await page.waitForFunction(
    () => !!document.querySelector('header .controls button[aria-label="暂停"]'),
  )
  await page.mouse.move(2, 100)
  await page.waitForTimeout(350)
  await shot('media-audio')
  await page.evaluate(() => app.setLang('en'))
  await page.emulateMedia({ colorScheme: 'light' })
  await movie.locator('video').waitFor()
  await button(header, 'Pause').click()
  await button(header, 'Play').click()
  await page.waitForFunction(() => player.active?.playing)
  await page.evaluate(() => {
    window.oldAudio = player.active.element
  })
  await movie.locator('.play').click()
  await page.waitForFunction(() => oldAudio.paused && player.active?.video && player.active.playing)
  await page.evaluate(async () => {
    window.video = player.active.element
    window.position = video.currentTime
    await app.enter('D:/Second')
    if (ui.app === app) throw Error('Chat did not change')
    ui.app.events = [{ type: 'user', message: { content: 'Second conversation' } }]
  })
  await cards.first().waitFor({ state: 'detached' })
  await page.waitForFunction(() => !video.paused && video.currentTime > position + 0.2)
  await header.waitFor()
  await page.evaluate(async () => {
    await ui.app.switchTo(app)
    if (ui.app !== app) throw Error('Chat did not resume')
  })
  await movie.locator('video').waitFor()
  assert.ok(await movie.locator('video').evaluate((n) => n === window.video && !n.paused))
  await button(header, 'Stop playback').click()
  await header.waitFor({ state: 'detached' })
  assert.ok(await page.evaluate(() => video.paused))
  await link('Audio').click()
  await page.waitForFunction(() => player.active?.playing)
  await button(header, 'Stop playback').click()
  await link('Delayed').click()
  await page.waitForFunction(() => !!window.releaseSlow)
  await link('Notes').click()
  await page.locator('[id^="view-document-"]:not([hidden])').waitFor()
  await page.locator('[id^="view-document-"]:not([hidden]) .media-card').waitFor()
  await page.evaluate(() => window.releaseSlow())
  await link('Image').click()
  await img.waitFor()
  assert.equal(await viewer.count(), 0)
  await page.keyboard.press('Escape')
  await img.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => app.documentPath), 'notes.md')
  await link('Missing').click()
  const missing = page.locator('.toast.error').filter({ hasText: 'File not found' })
  await missing.waitFor()
  await missing.waitFor({ state: 'detached', timeout: 3500 })
  assert.equal(await page.evaluate(() => app.error), '')
  await link('Broken').click()
  await viewer.locator('.fallback').waitFor()
  assert.deepEqual(await page.evaluate(() => fixtures.external), [])
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    app.events = []
    app.side = ''
    app.sideTabs = []
  })
  await page.waitForFunction(() => !Object.keys(fixtures.leases).length)
  assert.equal(await page.evaluate(() => app.draft.text), 'Keep this draft')
  assert.deepEqual(errors, [])
  console.log(
    'Inline media, playback handoff, full screen, narrow controls, stale opens, failure and cleanup passed',
  )
} catch (error) {
  if (page && !page.isClosed()) {
    console.log(
      await page.evaluate(() => ({
        text: document.body.innerText.slice(-460),
        active: window.player?.active?.path,
        requests: window.fixtures?.requests?.length,
        leases: window.fixtures?.leases,
      })),
    )
    await page.screenshot({ path: dir + '/failed.png' })
  }
  throw error
} finally {
  await browser?.close()
  await server.close()
}
