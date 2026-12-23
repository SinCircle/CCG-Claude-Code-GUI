// Windows: node scripts/project-removal-smoke.mjs
// All sessions, confirmation dialogs and recycling live inside this browser profile.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const cwd = 'D:\\Mock\\Alpha'
const other = cwd + '\\Notebook'
const ids = ['first', 'second', 'hidden', 'pinned', 'archived']
function mockDesktop({ cwd, other, ids }) {
  let rows = [...ids, 'kept', 'keep-pin', 'keep-archive'].map((id, i) => ({
    id,
    cwd: ids.includes(id) ? cwd : other,
    title: ['hidden', 'keep-pin', 'keep-archive'].includes(id) ? id : 'Review ' + id,
    updated: Date.now() - i * 1000,
  }))
  localStorage.setItem('cf:pinnedSessions', JSON.stringify(['pinned', 'keep-pin']))
  localStorage.setItem('cf:archivedSessions', JSON.stringify(['archived', 'keep-archive']))
  const mock = (window.fixture = { confirm: false, dialogs: [], recycled: [] })
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: () => 1,
    async invoke(command, args) {
      switch (command) {
        case 'launch_args':
          return { mode: 'global', cwd: 'D:\\Mock' }
        case 'take_launches':
          return []
        case 'list_sessions':
          return rows.slice()
        case 'plugin:dialog|message':
          mock.dialogs.push(args.message)
          return mock.confirm ? args.buttons?.OkCancelCustom?.[0] || 'Ok' : 'Cancel'
        case 'recycle_project':
          mock.recycled.push(args)
          rows = rows.filter((s) => !args.ids.includes(s.id))
          return
      }
    },
  }
}

const server = await createServer({
  cacheDir: '.qa/project-removal-vite',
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
    viewport: { width: 1200, height: 800 },
    reducedMotion: 'no-preference',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(8000)
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(mockDesktop, { cwd, other, ids })
  await page.goto(base)
  const sidebar = page.locator('.history')
  const project = sidebar.locator('.project').filter({ hasText: 'Alpha' })
  const next = sidebar.locator('.project').filter({ hasText: 'Notebook' })
  const search = sidebar.locator('.searchbox input')
  const remove = page.locator('.context-menu [data-action=delete-project]')
  const open = () => project.locator('.folder').click({ button: 'right' })
  const close = () => page.locator('.context-menu').waitFor({ state: 'detached' })
  await sidebar.locator('.pinned [data-session-id=pinned]').waitFor()
  await search.fill('Review')
  await sidebar.locator('.items[data-count="5"]').waitFor()
  await next.waitFor()
  assert.equal(await project.locator('.folder').getAttribute('aria-expanded'), 'true')

  // A hidden session currently being edited or running must block the whole operation.
  await page.evaluate(async (cwd) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = (window.app = ui.app)
    Object.assign(app, { cwd, id: 'hidden', view: 'chat', status: 'ready' })
    app.draft = { text: 'unsent', files: [] }
  }, cwd)
  for (const busy of [false, true]) {
    await page.evaluate((busy) => {
      app.busy = busy
      if (busy) app.draft = { text: '', files: [] }
    }, busy)
    await open()
    assert.ok(await remove.isDisabled())
    await page.keyboard.press('Escape')
    await close()
  }
  await page.evaluate((cwd) => {
    Object.assign(app, { busy: false, id: 'kept', cwd, draft: { text: 'keep me', files: [] } })
  }, other)
  await open()
  await remove.click()
  await close()
  const cancelled = await page.evaluate(() => fixture)
  assert.equal(cancelled.dialogs.length, 1)
  assert.match(cancelled.dialogs[0], /\b5\b/)
  assert.deepEqual(cancelled.recycled, [])
  assert.equal(await page.evaluate(() => app.allSessions.length), 8)
  await project.waitFor()

  // The search leaves one visible pin and archive, both from the removed project.
  // Their headings must collapse along with the group, without snapping siblings.
  await open()
  const trace = await next.evaluateHandle((el) => {
    fixture.confirm = true
    const groups = ['.project-group', '.pinned', '.archive'].map((s) =>
      document.querySelector('.history ' + s),
    )
    const positions = []
    let frame
    function sample() {
      positions.push([
        Math.round(el.getBoundingClientRect().top),
        ...groups.map((group) => Math.round(group.getBoundingClientRect().height)),
      ])
      frame = requestAnimationFrame(sample)
    }
    sample()
    return () => {
      cancelAnimationFrame(frame)
      return positions
    }
  })
  await remove.click()
  await project.waitFor({ state: 'detached' })
  await next.waitFor()
  await page.waitForTimeout(250)
  const frames = await trace.evaluate((finish) => finish())
  assert.deepEqual(frames.at(-1), [Math.round((await next.boundingBox()).y), 0, 0, 0])
  for (const i of [0, 1, 2, 3]) {
    const start = frames[0][i],
      end = frames.at(-1)[i]
    assert.ok(
      frames.some((row) => row[i] < start && row[i] > end),
      JSON.stringify(frames),
    )
  }

  const moved = await page.evaluate(() => fixture.recycled)
  assert.equal(moved.length, 1)
  assert.equal(moved[0].cwd, cwd)
  assert.deepEqual(moved[0].ids.sort(), [...ids].sort())
  await search.fill('')
  await sidebar.locator('.items[data-count="3"]').waitFor()
  assert.deepEqual(await page.evaluate(() => app.allSessions.map((s) => s.id).sort()), [
    'keep-archive',
    'keep-pin',
    'kept',
  ])
  assert.equal(await page.evaluate(() => app.draft.text), 'keep me')
  for (const [key, id] of [
    ['pinnedSessions', 'keep-pin'],
    ['archivedSessions', 'keep-archive'],
  ])
    assert.deepEqual(await page.evaluate((key) => JSON.parse(localStorage.getItem('cf:' + key)), key), [
      id,
    ])

  // Once the current draft is cleared, removing its project returns to global history.
  await page.evaluate(() => {
    app.draft = { text: '', files: [] }
    app.scope = app.cwd
  })
  await sidebar.locator('.scope').waitFor()
  await next.locator('.folder').click({ button: 'right' })
  await remove.click()
  await next.waitFor({ state: 'detached' })
  await sidebar.locator('.items[data-count="0"]').waitFor()
  const landing = await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    return [app.view, app.scope, app.cwd, app.id, app.sessions.length]
  })
  assert.deepEqual(landing, ['history', '', '', '', 0])
  assert.equal(await sidebar.locator('.project').count(), 0)
  assert.deepEqual(errors, [])
  console.log('Project removal, safety guards, filtered chats and collapse motion OK')
} finally {
  await browser?.close()
  await server.close()
}
