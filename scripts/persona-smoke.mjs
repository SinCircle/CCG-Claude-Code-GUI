// Headless Edge, temporary IndexedDB, no OS file dialogs or real notifications.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/persona/vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await mkdir('.qa/persona', { recursive: true })
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1050, height: 780 }, locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.log(e.message)
  })
  await page.route('**/*', (r) =>
    r.request().url().startsWith(base) || /^(data|blob):/.test(r.request().url())
      ? r.continue()
      : r.abort(),
  )
  async function init() {
    await page.goto(base, { timeout: 45000 })
    await page.evaluate(async () => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      Object.assign(ui.app, {
        view: 'chat',
        historyOpen: false,
        cwd: 'D:/Mock',
        events: [],
        status: 'ready',
      })
      ui.app.setLang('zh')
      window.app = ui.app
      window.p = (await import('/src/lib/settings/personalization.svelte.ts')).appearance
      window.icons = []
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          if (cmd === 'export_style') {
            window.theme = args.css
            return true
          }
          if (cmd === 'set_persona_icon') return window.icons.push(args.length)
          if (cmd === 'list_sessions') return []
          if (cmd === 'claude_options') return {}
        },
      }
      window.isTauri = true
    })
    await page.waitForFunction(() => window.p.ready)
  }
  const open = async () => {
    await page.keyboard.press('Control+,')
    await page.locator('[data-page=appearance]').click()
    await page.locator('.persona .choice').waitFor()
  }
  const panel = page.locator('.settings-row.persona')
  const choice = panel.locator('.choice')
  const shot = async (name) => {
    await page.waitForTimeout(290)
    await page.screenshot({ path: '.qa/persona/' + name + '.png' })
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const option = (name) => page.getByRole('option', { name, exact: true })
  const choose = async (name) => {
    await choice.click()
    await option(name).click()
  }
  const applied = async (name) => {
    await page.waitForFunction((name) => window.p.persona.name === name, name)
    await choice.waitFor()
    assert.equal(await choice.innerText(), name)
  }
  const pool = (kind) => panel.locator('[data-pool="' + kind + '"]')
  const upload = (kind, files) => pool(kind).locator('input[type=file]').setInputFiles(files)
  async function browse(trigger, files, multiple) {
    const [dialog] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()])
    assert.equal(dialog.isMultiple(), multiple)
    await dialog.setFiles(files)
  }
  const data = async (path, type) => ({
    name: 'private.' + type,
    mimeType: 'image/' + type,
    buffer: await readFile(path),
  })
  const gif = await data('src/lib/claude-working.gif', 'gif')
  const png = await data('src-tauri/icons/notification.png', 'png')
  const apng = await data('src/lib/deepseek/running-whale@2x.png', 'png')
  const saveStyle = async () => {
    await page.evaluate(() => (window.theme = undefined))
    await button('导出').click()
    await page.waitForFunction(() => !!window.theme)
    return page.evaluate(() => window.theme)
  }
  const load = async (text) =>
    page
      .locator('input[accept=".css"]')
      .setInputFiles({ name: 'test.ccg.css', mimeType: 'text/css', buffer: Buffer.from(text) })
  await init()
  await open()
  await applied('Claude')
  assert.equal(await panel.locator('.settings-label').innerText(), '形象')
  assert.equal(await choice.getAttribute('aria-label'), '形象')
  assert.equal(await panel.locator('button').count(), 1)
  assert.ok(
    await panel.evaluate(
      (node) =>
        node.getBoundingClientRect().right -
          node.querySelector('.choice').getBoundingClientRect().right <
        1,
    ),
  )
  await choice.click()
  await option('DeepSeek').hover()
  await option('DeepSeek').locator('.whale').waitFor()
  await shot('dropdown')
  await option('DeepSeek').click()
  await applied('DeepSeek')
  await page.waitForFunction(() => window.icons.includes(96 * 96 * 4))
  const whale = await saveStyle()
  assert.match(whale, /@ccg-persona 1 "deepseek"/)
  await page.keyboard.press('Escape')
  await page.locator('.center > img').waitFor()
  assert.match(await page.locator('.center > img').getAttribute('src'), /deepseek|234d6bfe/)
  await page.evaluate(() => {
    window.app.events = [{ type: 'user', message: { content: 'Hello' } }]
    window.app.busy = true
  })
  await page.locator('.thread .whale').waitFor()
  const sampled = await page.locator('.thread .whale').evaluate(async (el) => {
    const url = getComputedStyle(el).maskImage.slice(5, -2)
    const bytes = await (await fetch(url)).arrayBuffer()
    const decoder = new ImageDecoder({ type: 'image/png', data: bytes })
    await decoder.tracks.ready
    const track = decoder.tracks.selectedTrack
    const result = [track.frameCount, track.repetitionCount, el.clientWidth, el.clientHeight]
    decoder.close()
    return result
  })
  assert.deepEqual(sampled, [60, Infinity, 18, 18])
  // Loading an animated image as a CSS mask is only useful if it paints
  // different frames. Compare the actual slot after the intro has settled.
  const tail = page.locator('.thread .whale')
  const frames = new Set()
  await page.waitForTimeout(500)
  for (let i = 0; i < 5; i++) {
    frames.add((await tail.screenshot()).toString('base64'))
    await page.waitForTimeout(75)
  }
  assert.ok(frames.size > 1, 'DSH whale did not animate')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.thread .slot img').waitFor()
  assert.equal(await page.locator('.thread .whale').count(), 0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    window.app.busy = false
    window.app.events = []
  })
  await open()
  await page.mouse.move(6, 6)
  await shot('closed')
  await choose('新建形象…')
  const name = panel.locator('input.name')
  assert.equal(await name.inputValue(), '我的形象')
  assert.equal(await name.getAttribute('aria-label'), '形象名称')
  await name.fill('海风')
  await shot('new')
  await browse(button('添加静态图'), [png, gif], true)
  await pool('still').locator('.uploaded').nth(1).waitFor()
  await upload('motion', [gif, apng])
  await pool('motion').locator('.uploaded').nth(1).waitFor()
  assert.ok(
    await button('保存并使用').evaluate(
      (el) => getComputedStyle(el).backgroundColor === getComputedStyle(document.body).color,
    ),
  )
  await page.mouse.move(6, 6)
  await shot('group')
  await page.setViewportSize({ width: 500, height: 640 })
  await shot('narrow')
  assert.ok(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  await button('保存并使用').click()
  await applied('海风')
  await page.setViewportSize({ width: 1050, height: 780 })
  const theme = await saveStyle()
  assert.ok(theme.includes('data:image/gif;base64,' + gif.buffer.toString('base64')))
  assert.ok(theme.includes('data:image/png;base64,' + apng.buffer.toString('base64')))
  assert.doesNotMatch(theme, /private\.|blob:/)
  await page.keyboard.press('Escape')
  await page.locator('.settings').waitFor({ state: 'detached' })
  // Force opposite draws in two new appearances. Change the RNG and the
  // event array mid-thought, so drawing on every update fails this check.
  const mark = page.locator('.thread .slot img')
  for (const seed of [0.01, 0.99]) {
    await page.evaluate((n) => {
      window.realRandom = Math.random
      Math.random = () => n
      window.app.events = [{ type: 'user', message: { content: 'Test' } }]
      window.app.busy = true
    }, seed)
    await mark.waitFor()
    const snapshot = async () =>
      mark.evaluate(async (el) => {
        await el.decode()
        const data = await (await fetch(el.currentSrc)).blob()
        return { url: el.currentSrc, type: data.type, size: data.size }
      })
    const src = await snapshot()
    assert.equal(src.type, seed < 0.5 ? 'image/gif' : 'image/png')
    assert.equal(src.size, (seed < 0.5 ? gif : apng).buffer.length)
    await page.evaluate((n) => {
      Math.random = () => 1 - n
      window.app.events = [...window.app.events]
    }, seed)
    await page.waitForTimeout(1050)
    assert.deepEqual(await snapshot(), src)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(
      (old) => document.querySelector('.thread .slot img')?.currentSrc !== old,
      src.url,
    )
    assert.equal((await snapshot()).type, 'image/png')
    await page.evaluate(() => {
      Math.random = window.realRandom
      window.app.events = []
      window.app.busy = false
    })
    await mark.waitFor({ state: 'detached' })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await init()
  await open()
  await applied('海风')
  await choose('编辑当前形象…')
  await pool('motion').getByRole('button', { name: 'DeepSeek' }).click()
  await pool('motion').locator('.uploaded .tile').first().click()
  assert.equal(await pool('motion').locator('.uploaded [aria-pressed=true]').count(), 2)
  await browse(button('替换静态图 2'), [png], false)
  await pool('still').locator('.uploaded').nth(1).hover()
  await button('移除静态图 2').click()
  assert.equal(await pool('still').locator('.uploaded').count(), 1)
  await upload('motion', [{ ...gif, buffer: Buffer.from('not a valid image') }])
  await panel.locator('[role=alert]').waitFor()
  assert.equal(await pool('motion').locator('.uploaded').count(), 2)
  await button('取消').click()
  assert.equal(await saveStyle(), theme)
  await choose('Claude')
  await applied('Claude')
  assert.ok(!(await saveStyle()).includes('base64,'))
  await load(theme)
  await applied('海风')
  assert.equal(await page.evaluate(() => window.p.value.groups.length), 1)
  await load(theme.replace('data:image/gif;base64,', 'https://invalid.example/'))
  await page.locator('.settings-error').waitFor()
  await applied('海风')
  await choose('编辑当前形象…')
  await button('删除形象').click()
  await page.getByRole('dialog', { name: '删除这个形象？' }).waitFor()
  await button('删除').click()
  await applied('Claude')
  assert.equal(await page.evaluate(() => window.p.value.groups.length), 0)
  await load(theme)
  await applied('海风')
  const sameName = whale.replace('"deepseek"', '{"name":"海风","still":"deepseek","motion":"claude"}')
  await load(sameName)
  await applied('海风 (2)')
  await load(theme)
  await applied('海风')
  await load(sameName)
  await applied('海风 (2)')
  assert.equal(await page.evaluate(() => window.p.value.groups.length), 2)
  await load(await readFile('docs/styles/mist.ccg.css'))
  await page.waitForFunction(() => window.p.value.css.includes('Mist'))
  await applied('海风 (2)')
  await page.emulateMedia({ colorScheme: 'dark' })
  await choice.click()
  await option('海风').hover()
  await shot('dark')
  await choice.press('Escape')
  await button('恢复默认').click()
  await applied('Claude')
  assert.equal(await page.evaluate(() => window.p.value.groups.length), 2)
  await button('撤销上次更改').click()
  await applied('海风 (2)')
  await load(whale)
  await applied('DeepSeek')
  // Reopen before the prior settings outro has finished. The current
  // editor must still own Escape and protect an unsaved group.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+,')
  await page.locator('.settings:not([inert]) [data-page=appearance]').click()
  await page.locator('.settings[inert]').waitFor({ state: 'detached' })
  await choose('新建形象…')
  await name.fill('DeepSeek')
  assert.equal(await button('保存并使用').isDisabled(), true)
  await name.fill('星海')
  await pool('still').getByRole('button', { name: 'Claude' }).click()
  await name.press('Escape')
  await button('继续编辑').click()
  assert.equal(await name.inputValue(), '星海')
  await page.locator('.settings dialog').waitFor({ state: 'detached' })
  await panel.locator('.primary').click()
  await applied('星海')
  const mixed = await saveStyle()
  assert.match(mixed, /"name":"星海","still":"claude","motion":"deepseek"/)
  assert.doesNotMatch(mixed, /base64|海风/)
  await page.evaluate(() => window.app.setLang('en'))
  assert.equal(await panel.locator('.settings-label').innerText(), 'Avatar')
  assert.equal(await choice.getAttribute('aria-label'), 'Avatar')
  await choose('Edit current avatar…')
  assert.equal(await name.getAttribute('aria-label'), 'Avatar name')
  await panel.getByRole('button', { name: 'Delete avatar' }).waitFor()
  await page.mouse.move(8, 8)
  await shot('english')
  await name.press('Escape')
  await applied('星海')
  await page.keyboard.press('Escape')
  await page.locator('.settings').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log(
    'Avatar dropdown, DSH APNG, reduced motion, import/export, presets, invalid data, reload and deletion passed',
  )
} finally {
  await browser?.close()
  await server.close()
}
