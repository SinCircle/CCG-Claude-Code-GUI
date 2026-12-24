// Test the final row at the actual WebView scroll boundary, including 150% scaling.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, cwd, profile }) => {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const dir = join(dirname(cwd), '.claude', 'projects', 'ccg-test-fixtures')
  let count = 0
  for (const item of readdirSync(dir)) {
    if (!item.endsWith('.jsonl')) continue
    const path = join(dir, item)
    if (!readFileSync(path, 'utf8').includes('项目的文档') || count >= 4) continue
    const date = new Date(Date.now() - (40 + count++) * 3600000)
    // History is ordered by the last chat message, not by metadata writes.
    assert.equal(realpathSync.native(path), path)
    const row = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(row.type, 'user')
    row.timestamp = date.toISOString()
    writeFileSync(path, JSON.stringify(row) + '\n')
    utimesSync(path, date, date)
    // Give the first recent project a session disclosure before the next project.
    if (count === 1) {
      const old = new Date(Date.now() - 5 * 86400000)
      const sessionId = randomUUID()
      const other = join(dir, sessionId + '.jsonl')
      const chat = { ...row, sessionId, uuid: randomUUID(), timestamp: old.toISOString() }
      writeFileSync(other, JSON.stringify(chat) + '\n', { flag: 'wx' })
      utimesSync(other, old, old)
    }
  }
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+,')
  await page.getByText('English', { exact: true }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+h')
  const sidebar = page.locator('.history')
  const list = sidebar.locator('.items')
  const more = sidebar.locator('[data-older=projects]')
  await more.waitFor()
  const projects = list.locator('.folder')
  assert.equal(await projects.count(), 5)
  const chats = list.locator('[data-older^="old/"]')
  await chats.waitFor()
  const gaps = []
  async function check(name) {
    await page.waitForFunction(() =>
      document
        .querySelector('.history')
        ?.getAnimations({ subtree: true })
        .every((a) => a.effect?.getComputedTiming().endTime === Infinity || a.playState === 'finished'),
    )
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await page.mouse.move(420, 40)
    await page.waitForTimeout(160)
    const bounds = await more.evaluate((el) => {
      const nav = el.closest('.history'),
        list = el.closest('.items')
      const b = el.getBoundingClientRect()
      const visible = list.getBoundingClientRect()
      const footer = nav.querySelector('footer').getBoundingClientRect()
      const settings = nav.querySelector('.settings-link').getBoundingClientRect()
      const center = (button) => {
        const rect = button.getBoundingClientRect()
        return rect.left + rect.width / 2
      }
      const actions = [...nav.querySelectorAll('.heading > button, .project .create')]
      if (!nav.closest('.overlay')) actions.push(document.querySelector('header .new-chat'))
      const centers = actions.map(center)
      const range = document.createRange()
      range.selectNodeContents(el)
      const t = range.getBoundingClientRect()
      const rows = Array.from(list.querySelectorAll('.project, .session, .more'))
      const steps = rows.slice(1).flatMap((row, i) => {
        const prev = rows[i]
        if (!row.matches('.more') && !prev.matches('.more')) return []
        return [row.getBoundingClientRect().top - prev.getBoundingClientRect().top]
      })
      return {
        columnOffset: Math.max(...centers) - Math.min(...centers),
        steps,
        height: b.height,
        gap: footer.top - visible.bottom,
        footerGap: nav.getBoundingClientRect().bottom - footer.bottom,
        buttonVisible:
          settings.top >= footer.top && settings.bottom <= footer.bottom && settings.height > 30,
        inset: visible.bottom - b.bottom,
        textBottom: t.bottom,
        edge: visible.bottom,
        hit: [b.top + 2, b.bottom - 2].every((y) =>
          el.contains(document.elementFromPoint(b.left + 32, y)),
        ),
        client: list.clientHeight,
        full: list.scrollHeight,
        scroll: list.scrollTop,
      }
    })
    console.log(name, JSON.stringify(bounds))
    assert.ok(bounds.columnOffset < 1, name + ' sidebar action alignment')
    if (name === 'short' || name === 'bottom' || name === 'collapsed')
      await sidebar.screenshot({ path: '.qa/sidebar-' + name + '.png', scale: 'device' })
    assert.ok(
      bounds.height >= 31 && bounds.hit && bounds.textBottom < bounds.edge && bounds.inset >= 18,
      name,
    )
    assert.equal(bounds.steps.length, 3, name)
    assert.ok(
      bounds.steps.every((step) => Math.abs(step - 32) < 1),
      name + ' row steps ' + bounds.steps,
    )
    assert.ok(
      bounds.buttonVisible && Math.abs(bounds.footerGap) < 1,
      'Settings must stay pinned below the list',
    )
    gaps.push(bounds.gap)
  }
  await check('initial')
  await chats.click()
  await check('more chats')
  await chats.click()
  for (let i = 3; i <= 4; i++) await projects.nth(i).click()
  await check('short')
  await page.setViewportSize({ width: 1040, height: 464 })
  await check('bottom')
  await more.click()
  await check('expanded')
  await more.click()
  await check('collapsed')
  await page.setViewportSize({ width: 620, height: 720 })
  await check('overlay')
  await page.setViewportSize({ width: 960, height: 790 })
  await check('resized')
  assert.ok(
    gaps.every((v) => Math.abs(v) < 1),
    'The history scroll area must reach the settings footer ' + gaps,
  )
})
