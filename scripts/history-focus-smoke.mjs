// Windows: node scripts/history-focus-smoke.mjs [path-to-ccg.exe]
// Exercise the history drawer against desktopSmoke's isolated WebView and loopback model.
import assert from 'node:assert/strict'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page }) => {
  const draft = '请保留这段草稿'
  const area = page.locator('.composer textarea')
  const search = page.locator('.history .searchbox input')
  const side = page.locator('.side-chat textarea')
  const focused = (target) => target.evaluate((el) => el === document.activeElement)
  const resize = (width) => page.setViewportSize({ width, height: 600 })
  const press = (key) => page.keyboard.press(key)

  await area.waitFor()
  await resize(500)
  await page.locator('.layout.overlay').waitFor()
  await area.fill(draft)
  await press('Control+h')
  await page.locator('.history .searchbox input:focus').waitFor()
  await page.keyboard.type('no-such-query-229')
  await press('Enter')
  assert.equal(await search.inputValue(), 'no-such-query-229')
  assert.equal(await area.inputValue(), draft)
  await area.evaluate((el) => el.focus())
  assert.ok(await focused(search))
  await press('Escape')
  assert.equal(await search.inputValue(), '')
  await press('Escape')
  await page.locator('.composer textarea:focus').waitFor()

  // Keep shortcuts functional while a drawer is open.
  await press('Control+k')
  await search.fill('abc')
  await press('Control+k')
  await page.keyboard.type('xyz')
  assert.equal(await search.inputValue(), 'xyz')
  await page.locator('.history .searchbox button').click()
  assert.equal(await search.inputValue(), '')
  assert.ok(await focused(search))
  await press('Control+,')
  await page.locator('.settings h1').waitFor()
  assert.ok(await page.locator('main').evaluate((el) => el.inert))
  await press('Escape')
  await page.locator('.settings').waitFor({ state: 'detached' })
  await page.locator('.history .searchbox input:focus').waitFor()
  await page.locator('.history .settings-link').click()
  await page.locator('.settings h1').waitFor()
  await page.locator('header .settings-top .back').click()
  await page.locator('.settings').waitFor({ state: 'detached' })
  await page.locator('.history .settings-link:focus').waitFor()
  assert.equal(await area.inputValue(), draft)
  await page.locator('.scrim').click({ position: { x: 440, y: 150 } })
  await page.locator('.composer textarea:focus').waitFor()

  // Docked history leaves the editor usable. Crossing into overlay mode moves focus.
  await resize(1024)
  await page.locator('.layout:not(.overlay)').waitFor()
  await press('Control+h')
  await page.locator('.layout:not(.overlay) .history').waitFor()
  assert.ok(await focused(area))
  await resize(799)
  await page.locator('.history .searchbox input:focus').waitFor()
  await resize(800)
  await page.locator('.layout:not(.overlay) .history').waitFor()
  assert.ok(await focused(search))
  await area.focus()
  assert.ok(await focused(area))

  // Opening the panel must leave docked history visible and interactive,
  // including when the panel expands over the rest of the workspace.
  await resize(1024)
  await press('Control+b')
  await side.fill('侧聊草稿')
  const checkPanels = async () => {
    await page.locator('.layout:not(.overlay) .history').waitFor()
    await page.waitForFunction(() => {
      const nav = document.querySelector('.history').getBoundingClientRect()
      const pane = document.querySelector('aside')
      const right = pane.getBoundingClientRect()
      const chat = document.querySelector('.surface').getBoundingClientRect()
      return (
        Math.abs(right.right - innerWidth) < 1 &&
        Math.abs(nav.right - chat.left) < 1 &&
        Math.abs(right.left - (pane.classList.contains('expanded') ? nav.right : chat.right)) < 1 &&
        !pane.closest('[inert]')
      )
    })
    await search.focus()
    assert.ok(await focused(search))
    await side.focus()
    assert.ok(await focused(side))
  }
  await checkPanels()
  await page.locator('aside .expand-panel').click()
  await checkPanels()

  // Only a narrow-window drawer covers both editors.
  await resize(799)
  await page.locator('.history .searchbox input:focus').waitFor()
  await side.evaluate((el) => el.focus())
  assert.ok(await focused(search))
  await press('Escape')
  await page.locator('.side-chat textarea:focus').waitFor()
  assert.ok(await page.locator('aside.expanded').isVisible())
  assert.equal(await side.inputValue(), '侧聊草稿')
  assert.equal(await area.inputValue(), draft)
})
