// Headless Edge, isolated IndexedDB, in-memory image and Save As callback.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/appearance-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser, page
const errors = []
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--mute-audio'],
  })
  page = await browser.newPage({
    viewport: { width: 1120, height: 800 },
    colorScheme: 'light',
    locale: 'zh-CN',
  })
  page.setDefaultTimeout(9000)
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.log(e.message.slice(0, 200))
  })
  await page.route('**/*', (r) => {
    if (r.request().url().startsWith(base) || /^(blob:|data:)/.test(r.request().url()))
      return r.continue()
    errors.push('nonlocal request')
    return r.abort()
  })
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(0, 0)
    await page.screenshot({ path: '.qa/style-' + name + '.png', animations: 'disabled' })
    const overflow = await page
      .locator(
        '.settings-scroll,.settings-list,.settings-row:not([data-option]),.presets,.swatch,.workspace',
      )
      .evaluateAll((nodes) =>
        nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className),
      )
    assert.deepEqual(overflow, [], name)
    for (const row of await page.locator('.settings-row.surfaces').all()) {
      const widths = await row.evaluate((el) =>
        [el, ...el.children].map((child) => Math.round(child.getBoundingClientRect().width)),
      )
      assert.equal(new Set(widths).size, 1, name + ' background choices must span the row')
    }
    // The preference picker intentionally extends into its 18px inset.
    assert.ok(
      await page.locator('[data-option] [role=combobox]').evaluateAll((nodes) =>
        nodes.every((n) => {
          const box = n.getBoundingClientRect(),
            panel = n.closest('.settings-list').getBoundingClientRect()
          return box.left >= panel.left && box.right <= panel.right
        }),
      ),
    )
  }
  async function init() {
    await page.goto(base, { timeout: 45000 })
    await page.evaluate(async () => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const app = (window.app = ui.app)
      app.status = 'ready'
      app.view = 'chat'
      app.historyOpen = false
      app.cwd = 'D:/Mock'
      app.setLang('zh')
      app.events = [
        { type: 'user', message: { role: 'user', content: '这次更新改了什么？' } },
        {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: '**图表现在能显示全部 8 个分类。** 切换到表格也可以直接看到 8 行数据。\n\n粘贴长文本时会自动折叠为引用。要直接编辑原文，请按 `Ctrl+Shift+V`。\n\n```CCG preview\n{"type":"line","title":"每周构建耗时","unit":"秒","labels":["第1周","第2周","第3周","第4周","第5周","第6周","第7周","第8周"],"values":[68,55,59,49,54,46,41,32]}\n```',
              },
            ],
          },
        },
      ]
      window.__TAURI_INTERNALS__ = {
        invoke: async (command, args) => {
          if (command === 'export_style') {
            window.exported = args.css
            return true
          }
          if (command === 'claude_options') return {}
          if (command === 'set_claude_option') return { [args.key]: args.value }
          if (command === 'list_sessions') return []
        },
      }
    })
    await page.locator('.timeline .plot').waitFor()
  }
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const open = async () => {
    await page.keyboard.press('Control+,')
    await page.locator('[data-page=appearance]').click()
    await page.locator('.swatch:enabled').first().waitFor()
  }
  const waitColor = async (color, key = '--accent') =>
    page.waitForFunction(
      ([key, color]) =>
        getComputedStyle(document.documentElement).getPropertyValue(key).trim() === color,
      [key, color],
    )
  const choose = async (part, id) => {
    const selector = '[data-' + part + '=' + id + ']'
    await page.locator(selector + ':enabled').click()
    await page.locator(selector + '[aria-pressed=true]:enabled').waitFor()
  }
  const custom = (label) => page.locator('input[type=color][aria-label="' + label + '"]')
  await init()
  await open()
  await shot('default')
  await choose('preset', 'default')
  await choose('accent', 'default')
  assert.equal(await btn('撤销上次更改').count(), 0)
  await choose('preset', 'mist')
  await waitColor('#f3f7f6', '--bg')
  await waitColor('#c05b38')
  await choose('accent', 'iris')
  await waitColor('#6761af')
  await waitColor('#f3f7f6', '--bg')
  await shot('mixed')
  await choose('preset', 'default')
  await waitColor('#6761af')
  await waitColor('#f9f9f7', '--bg')
  await choose('preset', 'mist')
  await btn('深色').click()
  await waitColor('#b8acf3')
  await waitColor('#182421', '--bg')
  await custom('背景色').fill('#202422')
  await waitColor('#202422', '--bg')
  await choose('accent', 'default')
  await waitColor('#202422', '--bg')
  await waitColor('#ef9773')
  await btn('浅色').click()
  await waitColor('#f3f7f6', '--bg')
  await waitColor('#c05b38')
  await custom('强调色').fill('#2468a4')
  await waitColor('#2468a4')
  await choose('preset', 'linen')
  await waitColor('#2468a4')
  await waitColor('#faf6ed', '--bg')
  await btn('导出').click()
  await page.waitForFunction(() => !!window.exported)
  const mixed = await page.evaluate(() => window.exported)
  assert.ok(!mixed.includes('.timeline') && !mixed.includes('.composer'))
  await page.evaluate(() => (window.exported = null))
  await choose('preset', 'mist')
  await choose('accent', 'mist')
  await waitColor('#227869')
  await shot('mist')
  await btn('深色').click()
  await waitColor('#77cfb8')
  await shot('dark')
  await btn('浅色').click()
  await waitColor('#227869')
  await custom('强调色').fill('#2468a4')
  await waitColor('#2468a4')
  await page.locator('button[aria-label="撤销上次更改"]').click()
  await waitColor('#227869')
  const styleInput = page.locator('input[type=file]').last()
  const load = async (buffer) =>
    styleInput.setInputFiles({ name: 'demo.ccg.css', mimeType: 'text/css', buffer: Buffer.from(buffer) })
  await load(mixed)
  await waitColor('#2468a4')
  await waitColor('#faf6ed', '--bg')
  await init()
  await waitColor('#2468a4')
  await waitColor('#faf6ed', '--bg')
  await open()
  await page.locator('[data-preset=linen][aria-pressed=true]').waitFor()
  assert.equal(await page.locator('[data-accent][aria-pressed=true]').count(), 0)
  await load(await readFile('docs/styles/mist.ccg.css'))
  await waitColor('#227869')
  const picture = page.locator('input[type=file]').first()
  const image = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 1200
    c.height = 720
    const ctx = c.getContext('2d')
    const g = ctx.createLinearGradient(0, 0, 1000, 720)
    g.addColorStop(0, '#a0eed6')
    g.addColorStop(1, '#f6ddae')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 1200, 720)
    ctx.fillStyle = '#168777'
    ctx.beginPath()
    ctx.arc(1100, 440, 385, 0, Math.PI * 2)
    ctx.fill()
    return c.toDataURL().split(',')[1]
  })
  await picture.setInputFiles({
    name: 'private.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64'),
  })
  const opacity = page.locator('input[type=range]')
  await opacity.waitFor()
  await opacity.fill('19')
  await page.waitForFunction(
    () => document.documentElement.style.getPropertyValue('--ccg-veil') === '81%',
  )
  await shot('wallpaper')
  await btn('导出').click()
  await page.waitForFunction(() => !!window.exported)
  const exported = await page.evaluate(() => window.exported)
  assert.match(exported, /^\/\* @ccg-style 1 \| Mist/)
  assert.ok(exported.includes('data:image/png;base64,' + image))
  assert.ok(!/blob:|private\.png/.test(exported))
  await init()
  await waitColor('#227869')
  assert.equal(
    await page
      .locator('.surface')
      .evaluate((el) => getComputedStyle(el).backgroundImage.includes('blob:')),
    true,
  )
  assert.equal(
    await page.locator('.timeline .prompt').evaluate((el) => getComputedStyle(el).borderRadius),
    '16px',
  )
  assert.equal(
    await page.locator('.composer .box').evaluate((el) => getComputedStyle(el).borderRadius),
    '18px',
  )
  await shot('chat')
  await open()
  const code = page.locator('textarea[aria-label=CSS]')
  const header = '/* @ccg-style 1 | Example | Test */\n'
  for (const bad of [
    'unknown',
    header + '@import "https://invalid.example";',
    header + 'body { color:red }',
    header + ':root { --bg:#222222; --ink:#222222 }',
    header + '.preview {background-image:url(https://invalid.example)}',
    header + '.preview { display:none }',
    header + ':root { --accent:xyz }',
    'x'.repeat(65537),
    exported.replace('19%', '95%'),
    exported.replace(image, 'AAAA'),
    exported.replace('image/png', 'image/svg+xml'),
  ]) {
    await load(bad)
    await page.locator('.settings-error').waitFor()
    assert.equal(await code.count(), 0)
    await waitColor('#227869')
  }
  await load(await readFile('docs/styles/iris.ccg.css'))
  await waitColor('#6761af')
  assert.equal(await code.count(), 0)
  assert.equal(await opacity.count(), 0)
  await page.evaluate(() => {
    window.exported = null
  })
  await btn('导出').click()
  await page.waitForFunction(() => !!window.exported)
  assert.ok(await page.evaluate(() => !window.exported.includes('base64,')))
  await load(exported)
  await waitColor('#227869')
  assert.equal(await opacity.inputValue(), '19')
  assert.equal(await code.count(), 0)
  await btn('编辑 CSS').click()
  assert.ok(!(await code.inputValue()).includes('base64,'))
  await code.fill(header + ':root { --accent: #347aa4; }\n.timeline .prompt { border-radius: 10px; }')
  await page.locator('[data-page=general]').click()
  await btn('继续编辑').click()
  // Wait for the modal to release the editor before sending the shortcut.
  await page.locator('dialog.modal').waitFor({ state: 'detached' })
  await code.press('Control+s')
  await waitColor('#347aa4')
  await custom('正文颜色').fill('#183429')
  await waitColor('#183429', '--ink')
  await choose('preset', 'iris')
  await waitColor('#347aa4')
  await waitColor('#183429', '--ink')
  await choose('accent', 'linen')
  await waitColor('#9c642c')
  await waitColor('#f6f6fc', '--bg')
  await btn('编辑 CSS').click()
  assert.match(await code.inputValue(), /Example \| Test/)
  assert.match(await code.inputValue(), /border-radius: 10px/)
  assert.ok(!(await code.inputValue()).includes('#347aa4'))
  await btn('取消').click()
  assert.equal(await opacity.inputValue(), '19')
  await page.setViewportSize({ width: 500, height: 580 })
  await page.evaluate(() => app.setLang('en'))
  await shot('narrow')
  await page.setViewportSize({ width: 390, height: 690 })
  await shot('compact')
  await btn('Remove image').click()
  await opacity.waitFor({ state: 'hidden' })
  await load(exported)
  await opacity.waitFor()
  await btn('Reset').click()
  await waitColor('#c05b38')
  assert.equal(await opacity.count(), 0)
  await page.setViewportSize({ width: 1080, height: 740 })
  await page.locator('[data-page=preferences]').click()
  await page.locator('[data-option=outputStyle] [role=combobox]').click()
  await page.getByRole('option', { name: 'CCG Concise' }).waitFor()
  await shot('output-style')
  await page.getByRole('option', { name: 'CCG Concise' }).click()
  await page.getByRole('listbox').waitFor({ state: 'detached' })
  await page.evaluate(
    () =>
      (app.caps = {
        ...app.caps,
        available_output_styles: [
          'default',
          'Concise',
          'Proactive',
          'Explanatory',
          'Learning',
          'CCG Concise',
          'Writing',
        ],
      }),
  )
  // The menu closes on resize. Finish the viewport change before opening it.
  await page.setViewportSize({ width: 500, height: 460 })
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  const picker = page.locator('[data-option=outputStyle] [role=combobox]')
  await picker.click()
  const options = page.getByRole('listbox')
  await options.waitFor()
  assert.equal(await options.getByRole('option', { name: 'CCG Concise', exact: true }).count(), 1)
  assert.equal(await options.getByRole('option', { name: 'Writing', exact: true }).count(), 1)
  assert.equal(await options.getByRole('option', { name: 'Proactive', exact: true }).count(), 1)
  await picker.press('End')
  await shot('narrow-styles')
  assert.ok(
    await options.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.bottom <= innerHeight && rect.top >= 0 && el.clientWidth === el.scrollWidth
    }),
  )
  await picker.press('Home')
  await picker.press('ArrowDown')
  await picker.press('Enter')
  assert.equal((await picker.innerText()).trim(), 'Concise')
  await init()
  await waitColor('#c05b38')
  assert.equal(await page.locator('html[data-wallpaper]').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    'Presets, light/dark, palette, wallpaper, reload, single-file round trips, CSS validation, reset, narrow layout and output style passed',
  )
} catch (e) {
  await page?.screenshot({ path: '.qa/style-error.png', animations: 'disabled' }).catch(() => {})
  console.log(await page?.locator('.settings-error').allTextContents())
  throw e
} finally {
  await browser?.close()
  await server.close()
}
