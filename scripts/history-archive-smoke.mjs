// Windows: node scripts/history-archive-smoke.mjs
// No native dialog, real history or file operations.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

function mockDesktop() {
  localStorage.setItem('cf:onboarding', 'done')
  const sessions = ['Alpha', 'Beta', 'Gamma', 'Delta', 'draft:fresh'].map((id, i) => ({
    id,
    cwd: 'D:\\Mock\\' + id,
    title: id,
    updated: Date.now() - i * 1000,
  }))
  const mock = (window.fixture = { confirm: false, dialogs: [], recycled: [], locked: true })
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
          return []
        case 'list_sessions':
          return sessions.slice()
        case 'read_session':
          return new Promise((resolve) => (mock.finishRead = () => resolve([])))
        case 'plugin:dialog|message':
          mock.dialogs.push(args)
          return mock.confirm ? args.buttons?.OkCancelCustom?.[0] || 'Ok' : 'Cancel'
        case 'recycle_session': {
          const index = sessions.findIndex((s) => s.id === args.id && s.cwd === args.cwd)
          if (index === -1) throw new Error('Unknown session')
          if (mock.locked) throw new Error('Transcript in use')
          mock.recycled.push(args.id)
          sessions.splice(index, 1)
          return
        }
      }
    },
  }
}

const server = await createServer({
  cacheDir: '.qa/history-archive-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(8000)
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(mockDesktop)
  await page.goto(base)
  const sidebar = page.locator('.history')
  const search = sidebar.locator('.searchbox input')
  const heading = sidebar.locator('.archive-heading')
  const alpha = sidebar.locator('[data-session-id=Alpha]')
  const home = page.locator('.recent-item[data-session-id=Alpha]')
  const menu = (id) => page.locator('.context-menu [data-action="' + id + '"]')
  const action = async (row, id) => {
    await row.click({ button: 'right' })
    await menu(id).click()
    await page.locator('.context-menu').waitFor({ state: 'detached' })
  }

  await action(alpha, 'pin')
  await action(home, 'archive')
  assert.equal(await heading.getAttribute('aria-expanded'), 'false')
  assert.equal(await alpha.count(), 0)
  assert.equal(await home.count(), 0)
  assert.equal(await page.locator('.recent-item[data-session-id=Delta]').count(), 1)
  await sidebar.locator('[data-mode=recents]').click()
  await page.reload()
  await heading.waitFor()
  assert.equal(await alpha.count(), 0)
  await search.fill('Alpha')
  await search.press('ArrowDown')
  await sidebar.locator('.archive .pointed').waitFor()
  await search.press('Escape')
  await alpha.waitFor({ state: 'detached' })
  await heading.click()
  await action(alpha, 'unarchive')
  await sidebar.locator('.pinned [data-session-id=Alpha]').waitFor()
  assert.equal(await heading.count(), 0)
  await action(alpha, 'archive')
  await sidebar.locator('.archive .session').hover()
  await sidebar.locator('.unarchive-chat').click()
  await home.waitFor()
  await sidebar.locator('[data-session-id="draft:fresh"]').click({ button: 'right' })
  await menu('resume').waitFor()
  assert.equal((await menu('archive').count()) + (await menu('delete-session').count()), 0)
  await page.keyboard.press('Escape')
  await action(home, 'archive')
  await action(alpha, 'delete-session')
  assert.equal(await page.evaluate(() => window.fixture.dialogs.length), 1)
  assert.deepEqual(await page.evaluate(() => window.fixture.recycled), [])
  await page.evaluate(() => (window.fixture.confirm = true))
  await action(alpha, 'delete-session')
  await page.locator('.toast').filter({ hasText: 'Transcript in use' }).waitFor()
  assert.equal(await alpha.count(), 1)
  assert.deepEqual(await page.evaluate(() => window.fixture.recycled), [])
  for (const key of ['cf:archivedSessions', 'cf:pinnedSessions'])
    assert.deepEqual(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key), ['Alpha'])
  await page.evaluate(() => (window.fixture.locked = false))
  await action(alpha, 'delete-session')
  await heading.waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.fixture.recycled), ['Alpha'])
  for (const key of ['cf:archivedSessions', 'cf:pinnedSessions'])
    assert.deepEqual(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key), [])
  assert.equal(await home.count(), 0)
  const beta = sidebar.locator('[data-session-id=Beta]')
  await beta.click()
  await page.waitForFunction(() => window.fixture.finishRead !== undefined)
  await beta.click({ button: 'right' })
  assert.equal(await menu('delete-session').isDisabled(), true)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.fixture.finishRead())
  await sidebar.locator('[data-session-id=Beta][aria-current=page]').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Archive and restore, draft exclusions, cancellation, failed deletion and recycling passed.',
  )
} finally {
  await browser?.close()
  await server.close()
}
