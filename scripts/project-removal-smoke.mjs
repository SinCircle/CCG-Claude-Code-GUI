// Windows: node scripts/project-removal-smoke.mjs
// All sessions, confirmation dialogs and recycling live inside this browser profile.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const cwd = 'D:\\Mock\\Alpha'
const other = cwd + '\\Notebook'
const ids = ['first', 'second', 'hidden', 'pinned', 'archived']
function mockDesktop({ cwd, other, ids }) {
  localStorage.setItem('cf:onboarding', 'done')
  const rows = [...ids, 'kept', 'keep-pin', 'keep-archive'].map((id, i) => ({
    id,
    cwd: ids.includes(id) ? cwd : other,
    title: ['hidden', 'keep-pin', 'keep-archive'].includes(id) ? id : 'Review ' + id,
    updated: Date.now() - i * 1000,
  }))
  localStorage.setItem('cf:pinnedSessions', JSON.stringify(['pinned', 'keep-pin']))
  localStorage.setItem('cf:archivedSessions', JSON.stringify(['archived', 'keep-archive']))
  const mock = (window.fixture = {
    rows,
    lists: 0,
    starts: [],
    confirm: false,
    dialogs: [],
    recycled: [],
  })
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: () => 1,
    async invoke(command, args) {
      switch (command) {
        case 'launch_args':
          return { mode: 'global', cwd: 'D:\\Mock' }
        case 'default_workspace':
          return 'C:\\Users\\Mock\\.ccg\\default-workspace'
        case 'take_launches':
        case 'read_session':
          return []
        case 'cli_trust':
          return true
        case 'start_cli':
          mock.starts.push(args.resume)
          return
        case 'list_sessions':
          mock.lists++
          return mock.rows.slice()
        case 'plugin:dialog|message':
          mock.dialogs.push(args.message)
          return mock.confirm ? args.buttons?.OkCancelCustom?.[0] || 'Ok' : 'Cancel'
        case 'recycle_project':
          mock.recycled.push(args)
          mock.rows = mock.rows.filter((s) => !args.ids.includes(s.id))
          return
        case 'recycle_session':
          await new Promise((resolve, reject) => {
            mock.finish = (fail) => (fail ? reject(new Error('Transcript in use')) : resolve())
          }).finally(() => delete mock.finish)
          mock.rows = mock.rows.filter((s) => s.id !== args.id)
          return
      }
    },
  }
}

async function checkSessionRemoval(page, sidebar) {
  // Notebook is newer than all but the first Alpha chat. Removing that one reorders both projects.
  await page.evaluate(
    async ({ cwd, other }) => {
      const now = Date.now()
      fixture.rows = Array.from({ length: 9 }, (_, i) => ({
        id: 'a' + i,
        title: 'Review ' + i,
        cwd,
        updated: now - i * 1000,
      }))
      fixture.rows.push({ id: 'b', title: 'Kept', cwd: other, updated: now - 500 })
      await (await import('/src/lib/session.svelte.ts')).ui.app.refresh()
    },
    { cwd, other },
  )
  const row = (id) => sidebar.locator(`[data-session-id="${id}"]`)
  const more = sidebar.locator('.more')
  async function begin(id) {
    await row(id).click({ button: 'right' })
    await page.locator('.context-menu [data-action=delete-session]').click()
    await page.waitForFunction(() => !!fixture.finish)
    await sidebar.locator(`.session[aria-busy=true] [data-session-id="${id}"]`).waitFor()
  }

  // Hold the native response to check both pending and rejected recycling without touching disk.
  await begin('a1')
  await page.evaluate(() => fixture.finish(true))
  await page.locator('.toast').filter({ hasText: 'Transcript in use' }).waitFor()
  assert.equal(await sidebar.locator('.session[aria-busy=true]').count(), 0)
  assert.ok(await row('a1').isVisible())

  async function remove(id, shifts) {
    await begin(id)
    const { frames, lists } = await sidebar.evaluate(async (nav, tracked) => {
      const nodes = tracked.map((key) => nav.querySelector(`[data-session-id="${key}"]`))
      const positions = () =>
        nodes.map((el) => {
          if (!el.isConnected) throw new Error('Remounted ' + el.dataset.sessionId)
          return Math.round(el.getBoundingClientRect().top)
        })
      const frames = [positions()]
      const lists = fixture.lists
      const start = performance.now()
      fixture.finish()
      do {
        await new Promise(requestAnimationFrame)
        frames.push(positions())
      } while (performance.now() - start < 360)
      return { frames, lists: fixture.lists - lists }
    }, Object.keys(shifts))
    assert.equal(await row(id).count(), 0)
    assert.equal(lists, 0, 'Deleting ' + id + ' reloaded session history')
    for (const [i, key] of Object.keys(shifts).entries()) {
      const shift = shifts[key]
      const ys = frames.map((frame) => frame[i] - frames[0][i])
      const context = `Delete ${id}, track ${key}: ${ys}`
      assert.equal(ys.at(-1), shift, context)
      assert.ok(
        ys.every((y, j) => !j || y <= ys[j - 1]),
        context,
      )
      if (shift)
        assert.ok(
          ys.some((y) => y < 0 && y > shift),
          context,
        )
    }
  }

  const h = (await row('a1').boundingBox()).height
  await more.click()
  await row('a8').waitFor()
  await page.waitForTimeout(250)
  await remove('a1', { a2: -h, a6: -h, b: -h }) // Expanded, a6 crosses the preview boundary.
  await more.click()
  await row('a8').waitFor({ state: 'detached' })
  await remove('a2', { a3: -h, b: 0 }) // 8 → 7. A hidden chat fills the gap.
  await remove('a3', { a4: -h, b: -h }) // 7 → 6. Show more disappears.
  assert.equal(await more.count(), 0)
  await remove('a0', { b: -7 * h }) // Notebook moves above the Alpha heading and its six chats.
  await row('a4').click()
  await sidebar.locator('[data-session-id=a4][aria-current=page]').waitFor()
  await remove('a4', { a5: -h, b: 0 })
  assert.deepEqual(await page.evaluate(() => fixture.starts), ['a4', null])

  // Opening another chat during the exit must not start a second, abandoned CLI.
  await row('a5').click()
  await sidebar.locator('[data-session-id=a5][aria-current=page]').waitFor()
  await begin('a5')
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    fixture.starts = []
    fixture.finish()
    await new Promise(requestAnimationFrame)
    await ui.app.choose(ui.app.sessions.find((s) => s.id === 'b'))
  })
  await sidebar.locator('[data-session-id=b][aria-current=page]').waitFor()
  await page.waitForTimeout(250)
  assert.deepEqual(await page.evaluate(() => fixture.starts), ['b'])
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
  await checkSessionRemoval(page, sidebar)
  assert.deepEqual(errors, [])
  console.log('Project and session removal, safety guards, pagination and collapse motion OK')
} finally {
  await browser?.close()
  await server.close()
}
