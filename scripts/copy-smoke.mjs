// Headless Edge · real CCG menus, synthetic messages and an in-memory clipboard.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/copy-image-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(() => {
    window.copies = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: async (items) => window.copies.push(...items),
        writeText: async (text) => window.copies.push(text),
      },
    })
  })
  await page.goto(base)
  await page.locator('.layout:not(.invisible)').waitFor()
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const { inlineContent } = await import('/src/lib/inlineImages.ts')
    function bitmap(width, height, color) {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = color
      ctx.fillRect(width - 1, height - 1, 1, 1)
      return canvas
    }
    const app = ui.app
    app.view = 'chat'
    app.status = 'ready'
    app.historyOpen = false
    app.cwd = 'D:/Notes'
    const content = inlineContent('Check [Image #1]', [{ data: bitmap(420, 260, 'blue').toDataURL() }])
    app.events = [{ type: 'user', message: { role: 'user', content } }]
    app.draft = {
      text: '[Image #1]',
      files: [{ name: 'image.png', data: bitmap(310, 220, 'red').toDataURL() }],
    }
    // Match the PDF renderer's DOM, including a smaller display size.
    const sheet = document.createElement('div')
    sheet.className = 'sheet'
    sheet.style.cssText = 'position:fixed;left:100px;top:140px;z-index:10'
    const pdf = bitmap(320, 480, 'lime')
    pdf.style.width = '160px'
    sheet.append(pdf)
    document.body.append(sheet)
  })

  const menu = page.locator('.context-menu:not([inert])')
  async function check(selector, width, height, pixel) {
    await page.locator(selector).click({ button: 'right' })
    await menu.waitFor()
    assert.equal(await menu.locator('[data-action=reveal-file]').count(), 0)
    await menu.locator('[data-action=copy-image]').click()
    await page.waitForFunction(() => window.copies.length > 0)
    const result = await page.evaluate(async () => {
      const [item] = window.copies.splice(0)
      if (!(item instanceof ClipboardItem)) throw new Error('Expected a ClipboardItem')
      const png = await item.getType('image/png')
      const image = await createImageBitmap(png)
      const { width, height } = image
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(image, 1 - width, 1 - height)
      image.close()
      return [png.type, width, height, [...ctx.getImageData(0, 0, 1, 1).data]]
    })
    assert.deepEqual(result, ['image/png', width, height, pixel], selector)
  }
  const sent = '.thread .images .thumb'
  await check('.previews .thumb', 310, 220, [255, 0, 0, 255])
  await check(sent, 420, 260, [0, 0, 255, 255])
  await check('.thread [data-image-ref]', 420, 260, [0, 0, 255, 255])
  await page.locator(sent).click()
  await check('dialog.image-viewer[open] img', 420, 260, [0, 0, 255, 255])
  await page.keyboard.press('Escape')
  await check('.sheet canvas', 320, 480, [0, 255, 0, 255])
  await page.mouse.click(40, 250, { button: 'right' })
  await menu.locator('[data-action=new]').waitFor()
  assert.equal(await menu.locator('[data-action=copy-image]').count(), 0)
  await page.keyboard.press('Escape')
  const output = 'log line\n'.repeat(1900) + 'last line'
  const command = 'echo hello'
  await page.evaluate(
    async ({ output, command }) => {
      document.querySelector('.sheet').remove()
      const { ui } = await import('/src/lib/session.svelte.ts')
      const input = { command, description: 'Print a greeting' }
      const use = { type: 'tool_use', id: 'test', name: 'Bash', input }
      const result = { type: 'tool_result', tool_use_id: 'test', content: output }
      ui.app.events = [
        { type: 'assistant', message: { role: 'assistant', content: [use] } },
        { type: 'user', message: { role: 'user', content: [result] } },
        { type: 'assistant', message: { role: 'assistant', content: 'Result: `hello`' } },
      ]
    },
    { output, command },
  )
  async function copyText(selector, action, expected) {
    await page.locator(selector).click({ button: 'right' })
    await menu.locator('[data-action="' + action + '"]').click()
    assert.equal(await page.evaluate(() => window.copies.shift()), expected)
  }
  await copyText('.thread .prose code', 'copy-content', 'hello')
  await copyText('.thread .prose', 'copy-message', 'Result: `hello`')
  await page.locator('.thread .prose code').selectText()
  await copyText('.thread .prose code', 'copy', 'hello')
  await page.keyboard.press('Control+o')
  await page.locator('.tool button.line').click()
  await copyText('.command pre', 'copy-content', command)
  assert.equal((await page.locator('.data pre').textContent()).length, 16000)
  await copyText('.data pre', 'copy-content', output)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    ui.app.error = 'Something went wrong'
  })
  await copyText('.toast > div', 'copy', 'Something went wrong')

  // File-backed and pasted copies can share every pixel. Only the original
  // file can be revealed, including from a separately mounted image viewer.
  const origin = 'D:/Notes/原 图.png'
  await page.evaluate(async (path) => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    const data = app.draft.files[0].data
    window.revealed = []
    window.__TAURI_INTERNALS__ = {
      invoke: async (key, args) => {
        if (key === 'send_cli') return
        if (key === 'reveal_document') return window.revealed.push(args)
        if (key === 'preview_document') return { kind: 'image', content: data, path: args.path }
        if (key === 'inline_image') return data
        throw new Error('Unexpected call ' + key)
      },
    }
    app.events = []
    app.draft = {
      text: '[Image #1][Image #2]',
      files: [
        { name: 'image.png', data },
        { name: '原 图.png', path, data },
      ],
    }
    await app.turn(app.draft)
  }, origin)
  const enlarged = 'dialog.image-viewer[open] img'
  async function reveal(selector, path) {
    await page.locator(selector).click({ button: 'right' })
    await menu.locator('[data-action=copy-image]').waitFor()
    await menu.locator('[data-action=reveal-file]').click()
    assert.deepEqual(await page.evaluate(() => window.revealed.splice(0)), [{ cwd: 'D:/Notes', path }])
  }
  await reveal('.previews [data-image="2"] .thumb', origin)
  await reveal('.thread .images [data-image="2"] .thumb', origin)
  const link = '.thread [data-image-ref][data-image="2"]'
  await reveal(link, origin)
  await page.locator(link).click()
  await reveal(enlarged, origin)
  await page.keyboard.press('Escape')
  await page.locator('.thread .images [data-image="1"] .thumb').click()
  await check(enlarged, 310, 220, [255, 0, 0, 255])
  await page.keyboard.press('Escape')
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    const input = { file_path: 'assets/图.png' }
    const use = { type: 'tool_use', id: 'r', name: 'Read', input }
    const result = { type: 'tool_result', tool_use_id: 'r', content: 'ok' }
    app.events = [
      { type: 'assistant', message: { content: [use] } },
      { type: 'user', message: { content: [result] } },
    ]
  })
  await reveal('.thread .picture', 'D:/Notes/assets/图.png')
  await page.locator('.thread .picture').click()
  await reveal(enlarged, 'D:/Notes/assets/图.png')
  await page.keyboard.press('Escape')
  await page.evaluate(async (path) => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    await app.openDocument(path)
  }, origin)
  await reveal('[id^="view-document-"]:not([hidden]) .picture', origin)
  await page.locator('[id^="view-document-"]:not([hidden]) .picture').click()
  await reveal(enlarged, origin)
  assert.deepEqual(errors, [])
  console.log(
    'Images, PDF canvas, selection, messages, commands, full output, errors and blank menu OK.',
  )
} finally {
  await browser?.close()
  await server.close()
}
