// Headless Edge, synthetic local history. No real CLI, clipboard or folders.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/project-order-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 800 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const base = server.resolvedUrls.local[0]
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  page.setDefaultTimeout(8000)
  const a = 'D:\\Work\\Notes',
    b = 'C:\\资料 与图\\Notes',
    c = 'D:\\Work\\Gamma'
  const d = 'D:\\Work\\New'
  const rows = [a, b, c, b].map((cwd, i) => ({
    id: 'row-' + i,
    cwd,
    updated: Date.now() - i * 10000,
    title: 'Chat ' + i,
  }))
  const list = page.locator('.history .items')
  const checkEdges = (top, bottom) =>
    page.waitForFunction(
      ([top, bottom]) => {
        const el = document.querySelector('.history .items')
        return (
          getComputedStyle(el, '::before').opacity === String(top) &&
          getComputedStyle(el, '::after').opacity === String(bottom)
        )
      },
      [top, bottom],
    )
  const folder = (cwd) => list.locator('.folder[title=' + JSON.stringify(cwd) + ']')
  const titles = () => list.locator('.folder').evaluateAll((els) => els.map((el) => el.title))
  const editor = page.locator('.composer textarea')
  async function load() {
    await page.goto(base, { timeout: 60000 })
    await page.locator('.layout:not(.invisible)').waitFor()
    await page.evaluate(async (rows) => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      window.ui = ui
      window.rows = rows
      window.calls = []
      window.__TAURI_INTERNALS__ = {
        invoke: async (name) => {
          window.calls.push(name)
          if (name === 'list_sessions') return window.rows
          if (name === 'search_messages')
            return new Promise((resolve) => {
              window.finishSearch = () => resolve({})
            })
          return []
        },
      }
      Object.assign(ui.app, {
        view: 'chat',
        status: 'ready',
        cwd: rows[0].cwd,
        id: rows[0].id,
        historyOpen: true,
      })
      await ui.app.refresh()
    }, rows)
    await folder(b).waitFor()
    await editor.waitFor()
  }
  async function drag(path, to, marker, cancel = false, during) {
    const start = await folder(path).boundingBox()
    const target = await to.boundingBox()
    await page.mouse.move(start.x + 40, start.y + start.height / 2)
    await page.mouse.down()
    if (during) await during()
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
    await page.locator(marker).waitFor()
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.locator('.session-ghost, [data-insert], [data-file-drop]').waitFor({ state: 'detached' })
  }
  await load()
  assert.deepEqual(await titles(), [a, b, c])
  await checkEdges(0, 0)
  const settings = await page.locator('.history .settings-link').evaluate((el) => {
    const button = el.getBoundingClientRect()
    const footer = el.parentElement.getBoundingClientRect()
    return [footer.height, button.height, button.top - footer.top, footer.bottom - button.bottom]
  })
  assert.deepEqual(settings, [43, 35, 2, 6])
  await drag(c, folder(a), '[data-insert=before]', true)
  assert.deepEqual(await titles(), [a, b, c])
  await drag(c, folder(a), '[data-insert=before]')
  assert.deepEqual(await titles(), [c, a, b])
  await drag(a, folder(b), '[data-insert=after]')
  assert.deepEqual(await titles(), [c, b, a])
  assert.equal(await list.locator('.folder[aria-expanded=false]').count(), 0)
  await folder(a).click()
  await folder(a).press('Alt+ArrowUp')
  assert.deepEqual(await titles(), [c, a, b])
  assert.equal(await folder(a).getAttribute('aria-expanded'), 'false')
  await folder(a).click()

  // A new message raises its session only. A new directory raises its whole group.
  rows[3].updated = Date.now() + 60000
  await page.evaluate(async (rows) => {
    window.rows = rows
    await ui.app.refresh()
  }, rows)
  assert.deepEqual(await titles(), [c, a, b])
  const sessionIds = () =>
    list.locator('[data-session-id]').evaluateAll((els) => els.map((el) => el.dataset.sessionId))
  assert.deepEqual(await sessionIds(), ['row-2', 'row-0', 'row-3', 'row-1'])
  await page.locator('[data-mode=recents]').click()
  assert.equal((await sessionIds())[0], 'row-3')
  await page.locator('[data-mode=projects]').click()
  rows.push({ id: 'row-4', title: 'Extra', cwd: d, updated: Date.now() - 86400000 })
  await load()
  assert.deepEqual(await titles(), [d, c, a, b])
  await page.evaluate(() => (ui.app.scope = rows[1].cwd))
  assert.deepEqual(await titles(), [b])
  await page.evaluate(() => (ui.app.scope = ''))
  assert.deepEqual(await titles(), [d, c, a, b])

  const search = page.locator('.history .searchbox input')
  await search.fill('Notes')
  assert.deepEqual(await titles(), [a, b])
  await page.waitForFunction(() => !!window.finishSearch)
  await drag(b, folder(a), '[data-insert=before]', false, async () => {
    await page.evaluate(() => window.finishSearch())
    assert.equal(await page.locator('.history .search-status').count(), 1)
  })
  await page.locator('.history .search-status').waitFor({ state: 'detached' })
  await search.fill('')
  assert.deepEqual(await titles(), [d, c, b, a])
  await folder(b).focus()
  await page.keyboard.press('Alt+ArrowDown')
  assert.deepEqual(await titles(), [d, c, a, b])
  assert.equal(await folder(b).evaluate((el) => el === document.activeElement), true)
  for (const hide of [true, false]) {
    await page.evaluate(async (hide) => {
      const { setArchived, setPinned } = await import('/src/lib/historyPreferences.ts')
      setPinned('row-1', hide)
      setArchived('row-3', hide)
      await ui.app.refresh()
    }, hide)
    assert.deepEqual(await titles(), hide ? [d, c, a] : [d, c, a, b])
  }

  // Ordinary path mentions retain the original case, separators and spaces.
  await editor.fill('before after')
  await editor.evaluate((el) => el.setSelectionRange(6, 6))
  await drag(b, editor, '.composer[data-file-drop]', true)
  assert.equal(await page.evaluate(() => ui.app.draft.text), 'before after')
  await drag(b, editor, '.composer[data-file-drop]')
  const draft = 'before @"' + b + '\\" after'
  assert.equal(await page.evaluate(() => ui.app.draft.text), draft)
  assert.equal(await page.locator('.composer .mirror mark').getAttribute('title'), b + '\\')
  assert.equal(await page.locator('.composer .mirror .lucide-folder').count(), 1)
  await page.evaluate(() => (ui.app.side = 'question'))
  const side = page.locator('.side-chat textarea')
  await side.waitFor()
  await drag(c, side, '.side-chat .entry[data-file-drop]')
  assert.equal(await page.evaluate(() => ui.app.sideDraft.trim()), '@"' + c + '\\"')
  assert.equal(await page.evaluate(() => ui.app.draft.text), draft)
  assert.equal(await page.evaluate(() => ui.app.cwd), a)
  assert.deepEqual(await titles(), [d, c, a, b])
  assert.equal(
    await page.evaluate(() => calls.includes('session_reference') || calls.includes('inline_image')),
    false,
  )
  await page.evaluate(() => (ui.app.side = ''))
  await page.setViewportSize({ width: 740, height: 760 })
  await page.locator('.workspace[inert]').waitFor()
  await drag(d, page.locator('.scrim'), '.composer[data-file-drop]')
  await page.locator('.history').waitFor({ state: 'detached' })
  assert.ok(await page.evaluate((path) => ui.app.draft.text.includes('@"' + path + '\\"'), d))
  await page.setViewportSize({ width: 1100, height: 720 })
  const fresh = 'D:/New folder.png/'
  await page.evaluate(async (cwd) => {
    await ui.app.openLaunch({ mode: 'new', cwd })
    ui.app.setHistoryVisible(true)
  }, fresh)
  await folder(fresh).waitFor()
  assert.deepEqual(await titles(), [fresh, d, c, a, b])
  assert.equal((await sessionIds()).length, rows.length)
  await page.evaluate(async (cwd) => ui.app.enter(cwd), c)
  assert.deepEqual(await titles(), [fresh, d, c, a, b])
  await drag(fresh, page.locator('.surface'), '.composer[data-file-drop]')
  assert.equal(await page.evaluate(() => ui.app.draft.text.trim()), '@"' + fresh + '"')
  assert.equal(await page.locator('.composer .mirror .lucide-folder').count(), 1)
  assert.equal(await page.evaluate(() => calls.includes('image_data')), false)

  // Without any composer the list should still reorder. Hold the pointer near
  // the bottom edge to reach a project that wasn't on screen at drag start.
  await page.evaluate(async () => {
    ui.app.view = 'history'
    window.rows = Array.from({ length: 40 }, (_, i) => ({
      id: 'long-' + i,
      cwd: 'D:/Long/' + i,
      updated: Date.now() - 1000 * i,
      title: 'Long ' + i,
    }))
    await ui.app.refresh()
  })
  await editor.waitFor({ state: 'detached' })
  const first = await folder('D:/Long/0').boundingBox()
  const box = await list.boundingBox()
  await page.mouse.move(first.x + 32, first.y + 16)
  await page.mouse.down()
  await page.mouse.move(box.x + 50, box.y + box.height - 5, { steps: 6 })
  await page.waitForFunction(() => document.querySelector('.history .items').scrollTop > 300)
  const movedTo = await folder('D:/Long/9').boundingBox()
  await page.mouse.move(movedTo.x + 32, movedTo.y + 16)
  await page.mouse.up()
  assert.deepEqual((await titles()).slice(8, 11), ['D:/Long/9', 'D:/Long/0', 'D:/Long/10'])
  for (const mode of ['projects', 'recents']) {
    await page.locator('[data-mode=' + mode + ']').click()
    await list.evaluate((el) => (el.scrollTop = 0))
    await checkEdges(0, 1)
    await list.evaluate((el) => (el.scrollTop = 120))
    await checkEdges(1, 1)
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
    await checkEdges(1, 0)
  }
  await page.setViewportSize({ width: 1100, height: 1600 })
  await checkEdges(0, 0)
  assert.deepEqual(errors, [])
  console.log(
    'Stable projects, reload, chat dates, drag, cancellation, keyboard, folder references and drawer OK',
  )
} finally {
  await browser?.close()
  await server.close()
}
