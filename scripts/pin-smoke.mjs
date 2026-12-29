// Windows: node scripts/pin-smoke.mjs release/ccg.exe
// desktopSmoke supplies an isolated WebView, temporary projects and a loopback model.
import assert from 'node:assert/strict'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot }) => {
  const history = page.locator('.history')
  const search = history.locator('.searchbox input')
  const section = history.locator('.pinned')
  const heading = section.locator('.pinned-heading')
  const rows = history.locator('.session .main')
  const row = (title) => rows.filter({ hasText: title })
  const pins = () => section.locator('.main .ellipsis').allTextContents()
  // A second right-click can arrive during the previous menu's inert outro.
  const menu = (action) => page.locator('.context-menu:not([inert]) [data-action=' + action + ']')
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('cf:pinnedSessions')))
  const times = () =>
    page.evaluate(async () => {
      const sessions = await window.__TAURI_INTERNALS__.invoke('list_sessions', { cwd: null })
      return sessions.map(({ id, updated }) => [id, updated])
    })
  const current = '工具调用分组与增量渲染'
  const old = '整理 examples 项目的文档'

  await page.locator('.composer textarea').waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+k')
  await row(current).waitFor()
  assert.equal(await section.count(), 0)
  assert.equal(await row(old).count(), 0)
  const before = await times()
  const currentId = await row(current).getAttribute('data-session-id')
  assert.equal(await rows.locator('time').count(), 0)
  const project = history.locator('.folder').filter({ hasText: 'demo-project' })
  await row(current).click({ button: 'right' })
  await menu('pin').click()
  await heading.waitFor()
  assert.deepEqual(await pins(), [current])
  assert.equal(await row(current).count(), 1)
  assert.equal(await row(current).innerText(), current)
  await project.click()
  assert.equal(await project.getAttribute('aria-expanded'), 'false')
  assert.equal(await row(current).count(), 1)

  // Search a project outside the three-day window, then use the row's hover action.
  await search.fill('examples')
  await row(old).waitFor()
  assert.equal(await section.count(), 0)
  const oldId = await row(old).getAttribute('data-session-id')
  const shortcut = history.locator('.session').filter({ hasText: old }).locator('.pin-chat')
  await page.mouse.move(1, 1)
  assert.equal(await shortcut.evaluate((el) => getComputedStyle(el).opacity), '0')
  // Stretch the short fixture title to measure the space available to a long one.
  const title = row(old).locator('.ellipsis')
  await title.evaluate((el) => (el.style.width = '100%'))
  // Width animates on search. Measure both edges in the same frame.
  const gap = (edge) =>
    title.evaluate((el, edge) => {
      const pin = el.closest('.session').querySelector('.pin-chat').getBoundingClientRect()
      return pin[edge] - el.getBoundingClientRect().right
    }, edge)
  assert.ok(Math.abs(await gap('right')) < 1)
  await row(old).press('Tab')
  assert.ok(await shortcut.evaluate((el) => el.matches(':focus-visible')))
  assert.ok((await gap('left')) >= -1)
  await search.focus()
  await row(old).hover()
  await history.locator('.search-status').waitFor({ state: 'hidden' })
  assert.ok((await gap('left')) >= -1)
  assert.equal(await row(old).locator('.snippet').count(), 0, 'The preview repeated the full title')
  await title.evaluate((el) => el.style.removeProperty('width'))
  await shortcut.click()
  assert.deepEqual(await pins(), [old])
  await search.fill('')
  assert.deepEqual(await pins(), [old, current])
  assert.equal(await project.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await stored(), [currentId, oldId])
  await history.locator('[data-mode=recents]').click()
  assert.deepEqual(await pins(), [old, current])
  await history.locator('[data-older=recents]').click()
  for (const title of [current, old]) assert.equal(await row(title).count(), 1)
  await history.locator('[data-older=recents]').click()
  await page.mouse.move(1, 1)
  await screenshot('history-pinned')

  // Search expands matching pins temporarily. Outside a search the user's
  // disclosure must survive switching modes and recreating the sidebar.
  await heading.click()
  await row(old).waitFor({ state: 'detached' })
  assert.equal(await row(old).count(), 0)
  await search.fill(current)
  assert.deepEqual(await pins(), [current])
  await search.press('ArrowDown')
  assert.equal(await section.locator('.pointed .main').getAttribute('data-session-id'), currentId)
  await search.press('Escape')
  assert.equal(await heading.getAttribute('aria-expanded'), 'false')
  await history.locator('[data-mode=projects]').click()
  const toggle = page.locator('header .history-button')
  await toggle.click()
  await history.waitFor({ state: 'detached' })
  await toggle.click()
  await heading.waitFor()
  assert.equal(await heading.getAttribute('aria-expanded'), 'false')
  assert.equal(await project.getAttribute('aria-expanded'), 'false')
  await heading.click()
  assert.deepEqual(await pins(), [old, current])

  // Unpinning returns each row to its original position, including hidden projects.
  await row(old).focus()
  await page.keyboard.press('Shift+F10')
  await menu('unpin').click()
  assert.deepEqual(await pins(), [current])
  assert.equal(await row(old).count(), 0)
  await row(current).click({ button: 'right' })
  await menu('unpin').click()
  await section.waitFor({ state: 'detached' })
  assert.equal(await row(current).count(), 0)
  await project.click()
  assert.equal(await row(current).innerText(), current)
  assert.deepEqual(await stored(), [])
  assert.deepEqual(await times(), before)
  assert.equal(await history.locator('.session.active').count(), 0)
  console.log('Shared pins, archived chats, search, disclosure and recency passed.')
})
