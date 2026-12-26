// Windows · node scripts/pdf-scroll-smoke.mjs
// Exercise the real right pane and PDF.js worker with an in-memory document.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const root = resolve('node_modules')
const cacheDir = await mkdtemp(join(root, '.ccg-pdf-'))
let server, browser
try {
  server = await createServer({
    cacheDir,
    server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
    logLevel: 'error',
  })
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1280, height: 720 },
    reducedMotion: 'reduce',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  const count = 25
  await page.setContent(`<style>
    @page { margin: 0; size: 400pt 800pt }
    @page wide { size: 800pt 400pt }
    body { margin: 0 }
    section { height: 32pt; background: #48c; break-after: page }
    section:nth-child(2) { page: wide }
  </style>${'<section></section>'.repeat(count)}`)
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
  await page.goto(base)
  page.setDefaultTimeout(12000)
  await page.evaluate(async (content) => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.view = 'chat'
    app.status = 'ready'
    app.cwd = 'D:/demo'
    window.__TAURI_INTERNALS__ = {
      invoke: async (key, { path }) => {
        if (key === 'document_directories') return []
        if (key === 'preview_document' && path === './sample.pdf') return { kind: 'pdf', path, content }
        throw new Error('Unexpected call ' + key)
      },
    }
    app.events = [
      { type: 'user', message: { role: 'user', content: 'Show the PDF' } },
      { type: 'assistant', message: { role: 'assistant', content: '[sample.pdf](./sample.pdf)' } },
    ]
  }, pdf.toString('base64'))
  await page.locator('.thread .file-link').click()
  const scroll = page.locator('.preview .pdf-scroll')
  const toolbar = page.locator('.preview .pages')
  const sheet = (n) => scroll.locator(`.sheet[data-page="${n}"]`)
  const canvas = (n) => sheet(n).locator('canvas')
  async function checkPage(n) {
    await toolbar.getByText(`${n} / ${count}`, { exact: true }).waitFor()
    await canvas(n).waitFor()
    assert.ok((await scroll.locator('.sheet canvas').count()) < count / 2, 'Too many live canvases')
  }
  await checkPage(1)
  assert.equal(await scroll.count(), 1)
  assert.equal(await scroll.locator('.sheet').count(), count)
  assert.equal(await toolbar.getByRole('button', { name: /Previous page|Next page/ }).count(), 0)
  const top = (await toolbar.boundingBox()).y

  // Wheel to a page break and check both pages are actually in the scrollport.
  await scroll.hover()
  const first = await canvas(1).boundingBox()
  const area = await scroll.boundingBox()
  await page.mouse.wheel(0, first.y + first.height - area.y - area.height / 2)
  await page.waitForFunction(() => {
    const box = document.querySelector('.preview .pdf-scroll').getBoundingClientRect()
    const rect = (n) =>
      document.querySelector(`.preview .sheet[data-page="${n}"] canvas`)?.getBoundingClientRect()
    const a = rect(1)
    const b = rect(2)
    return a && b && a.bottom > box.top + 40 && b.top >= a.bottom - 1 && b.top < box.bottom - 40
  })
  const second = await canvas(2).boundingBox()
  assert.ok(first.height > first.width && second.height < second.width, 'Lost page orientation')

  await sheet(13).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await checkPage(13)
  const width = await canvas(13).evaluate((el) => el.width)
  await toolbar.getByTitle('Zoom in').click()
  await page.waitForFunction(
    (w) => document.querySelector('.preview .sheet[data-page="13"] canvas')?.width > w * 1.2,
    width,
  )
  await checkPage(13)
  await toolbar.getByTitle('Fit width').click()
  await page.waitForFunction(
    (w) => document.querySelector('.preview .sheet[data-page="13"] canvas')?.width === w,
    width,
  )
  await checkPage(13)
  await scroll.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await checkPage(count)
  await canvas(1).waitFor({ state: 'detached' })
  await canvas(13).waitFor({ state: 'detached' })
  assert.ok(Math.abs((await toolbar.boundingBox()).y - top) < 1, 'Toolbar moved with the pages')

  // A discarded page can be read again, including by scrolling upwards.
  await scroll.hover()
  const last = await canvas(count).boundingBox()
  await page.mouse.wheel(0, -last.height)
  await checkPage(count - 1)
  await scroll.evaluate((el) => (el.scrollTop = 0))
  await checkPage(1)
  await canvas(count).waitFor({ state: 'detached' })
  assert.equal(
    await canvas(1).evaluate((el) => el.getContext('2d').getImageData(4, 4, 1, 1).data[2]),
    204,
  )
  assert.deepEqual(errors, [])
  console.log('PDF continuous scrolling, mixed sizes, zoom, page count and canvas disposal passed')
} finally {
  await browser?.close()
  await server?.close()
  if (dirname(cacheDir) === root) await rm(cacheDir, { recursive: true, force: true })
}
