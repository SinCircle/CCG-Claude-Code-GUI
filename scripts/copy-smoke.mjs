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
  await checkReplyCopy(page)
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
    'Images, PDF canvas, selection, messages, reply JPEG, commands, full output, errors and blank menu OK.',
  )
} finally {
  await browser?.close()
  await server.close()
}

async function checkReplyCopy(page) {
  const answer = [
    '**结论**：两个项目都已完成构建。',
    '## 构建时间',
    '| 项目 | 耗时 |\n| --- | --- |\n| 甲 | **2 秒** |\n| 乙 | 4 秒 |',
    '1. 记录时间 $t_0$。\n2. 检查 `export.ts` 里的结果。',
    '```ts\nconst result = "time"\n```',
    '```CCG preview\n{"type":"bar","title":"时长","labels":["甲","乙"],"values":[2,4]}\n```',
    '**最后一行**',
  ].join('\n\n')
  await page.evaluate(async (content) => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.events = [
      { type: 'user', message: { content: 'Original question' } },
      { type: 'assistant', message: { content } },
    ]
  }, answer)
  const reply = page.locator('.thread article:not(.user)')
  const prose = reply.locator(':scope > .prose')
  const controls = reply.locator('.reply-copy')
  const text = controls.locator('[data-copy]')
  const image = controls.locator('[data-copy-image]')
  assert.equal(await page.locator('.thread .user [data-copy-image]').count(), 0)
  await prose.locator('.preview .plot rect').first().waitFor()
  await prose.locator('.katex').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await prose.locator('p').first().hover()
  const original = await prose.boundingBox()
  const line = await prose.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
  assert.equal((await text.boundingBox()).y, original.y)
  assert.ok(Math.abs((await image.boundingBox()).y - original.y - line) < 0.1)
  await text.click()
  assert.equal(await page.evaluate(() => window.copies.shift()), answer)
  await image.click()
  const jpg = await page.evaluate(async () => {
    const item = window.copies.shift()
    const format = item.types.find((t) => t.endsWith('image/jpeg'))
    const blob = await item.getType(format)
    const header = [...new Uint8Array(await blob.slice(0, 3).arrayBuffer())]
    const bitmap = await createImageBitmap(blob)
    const { width, height } = bitmap
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    const [r, , , a] = ctx.getImageData(0, 0, 1, 1).data
    const hasInk = (y) =>
      ctx.getImageData(0, y, width, 90).data.some((v, i) => i % 4 === 0 && Math.abs(v - r) > 65)
    return { header, size: blob.size, width, height, a, first: hasInk(0), last: hasInk(height - 90) }
  })
  assert.deepEqual(jpg.header, [255, 216, 255])
  assert.ok(jpg.size <= 2 * 1024 * 1024)
  assert.ok(jpg.width >= original.width * 2 && jpg.height >= original.height * 2)
  assert.ok(jpg.a === 255 && jpg.first && jpg.last)
  const after = await prose.boundingBox()
  assert.equal(after.width, original.width)
  assert.equal(after.height, original.height)

  // Short messages need both buttons, even when the column exceeds one line.
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    const use = { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'a.md' } }
    const result = { type: 'tool_result', tool_use_id: 'read', content: 'ok' }
    app.events = [
      { type: 'user', uuid: 'prompt', message: { content: 'Question' } },
      { type: 'assistant', message: { content: [use] } },
      { type: 'user', message: { content: [result] } },
      { type: 'assistant', message: { content: 'One line', stop_reason: 'end_turn' } },
      { type: 'result', subtype: 'success', duration_ms: 12000, result: 'One line' },
    ]
  })
  const viewport = page.viewportSize()
  const user = page.locator('.thread article.user')
  const worked = page.locator('.thread .process > .summary .label')
  await worked.waitFor()
  for (const [width, size] of [
    [360, 16],
    [820, 13],
    [viewport.width, 14],
  ]) {
    await page.setViewportSize({ ...viewport, width })
    await page.evaluate(async (size) => {
      const { messageSize } = await import('/src/lib/appPreferences.svelte.ts')
      messageSize.value = size
    }, size)
    await checkActionColumn(user.locator('.prompt'), user.locator('.actions'), 'right')
    await checkActionColumn(prose, controls, 'left')
    const input = await page.locator('.composer').boundingBox()
    assert.equal((await worked.boundingBox()).x, input.x)
    assert.equal((await prose.boundingBox()).x, input.x)
  }
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.sideHistory = [{ question: 'Side question', response: 'Side answer' }]
    app.side = 'question'
  })
  const side = page.locator('.side-chat .answer')
  await checkActionColumn(side.locator('.prose'), side.locator('.reply-copy'), 'left')
  await checkActionColumn(prose, controls, 'left')
  assert.equal((await prose.boundingBox()).x, (await page.locator('.composer').boundingBox()).x)
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    app.side = ''
    app.sideHistory = []
  })
  await prose.hover()
  await image.hover()
  // Exercise the desktop IPC path without changing the user's clipboard.
  await page.evaluate(() => {
    window.isTauri = true
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, bytes) => {
        if (cmd !== 'copy_reply_jpeg' || !(bytes instanceof Uint8Array)) throw Error(cmd)
        window.copies.push(new Blob([bytes], { type: 'image/jpeg' }))
      },
    }
  })
  await image.click()
  await page.waitForFunction(() => window.copies.length > 0)
  const desktop = await page.evaluate(async () => {
    const { copyReplyImage } = await import('/src/lib/context-menu.ts')
    const short = await createImageBitmap(window.copies.shift())
    // High-entropy content exceeds the limit at full resolution.
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 2304
    const ctx = canvas.getContext('2d')
    const pixels = ctx.createImageData(canvas.width, canvas.height)
    const words = new Uint32Array(pixels.data.buffer)
    let seed = 1
    for (let i = 0; i < words.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      words[i] = (seed >>> 8) | 0xff000000
    }
    ctx.putImageData(pixels, 0, 0)
    const img = new Image()
    img.src = canvas.toDataURL('image/jpeg', 0.98)
    await copyReplyImage(Promise.resolve(img))
    const blob = window.copies.shift()
    const large = await createImageBitmap(blob)
    const result = { short: short.height, size: blob.size, width: large.width, height: large.height }
    short.close()
    large.close()
    delete window.__TAURI_INTERNALS__
    delete window.isTauri
    return result
  })
  assert.ok(desktop.short > 0 && desktop.short < jpg.height)
  assert.ok(desktop.width > 0 && desktop.width < 2304 && desktop.width === desktop.height)
  assert.ok(desktop.size <= 2 * 1024 * 1024)
  console.log('Reply JPEG bytes', jpg.size, 'high-entropy JPEG bytes', desktop.size)
}

async function checkActionColumn(message, column, side) {
  const before = await message.boundingBox()
  await message.hover()
  const first = column.locator(side === 'left' ? '[data-copy]' : '.edit-message')
  const second = column.locator(side === 'left' ? '[data-copy-image]' : '[data-copy]')
  await first.hover()
  await second.hover()
  const a = await first.boundingBox()
  const b = await second.boundingBox()
  const body = await message.boundingBox()
  const line = await message.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
  assert.deepEqual(body, before)
  assert.equal(a.x, b.x)
  assert.equal(a.width, 26)
  assert.equal(b.width, a.width)
  assert.ok(Math.abs(b.y - a.y - line) < 0.1)
  assert.ok(Math.abs(a.height - line) < 0.1 && Math.abs(b.height - line) < 0.1)
  assert.ok(Math.abs((a.y + b.y + b.height) / 2 - (body.y + body.height / 2)) < 0.1)
  assert.equal(side === 'left' ? body.x - a.x - a.width : a.x - body.x - body.width, 4)
  assert.ok(
    await column.evaluate((el) => {
      const frame = el.closest('.scroll, .log')
      const start = frame.getBoundingClientRect().left + frame.clientLeft
      const { left, right } = el.getBoundingClientRect()
      return left >= start && right <= start + frame.clientWidth
    }),
  )
}
