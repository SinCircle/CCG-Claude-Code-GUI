// Test the final row at the actual WebView scroll boundary, including 150% scaling.
import assert from 'node:assert/strict'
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
      const range = document.createRange()
      range.selectNodeContents(el)
      const t = range.getBoundingClientRect()
      return {
        height: b.height,
        gap: nav.getBoundingClientRect().bottom - visible.bottom,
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
    if (name === 'short' || name === 'bottom' || name === 'collapsed')
      await sidebar.screenshot({ path: '.qa/sidebar-' + name + '.png', scale: 'device' })
    assert.ok(
      bounds.height >= 31 && bounds.hit && bounds.textBottom < bounds.edge && bounds.inset >= 18,
      name,
    )
    gaps.push(bounds.gap)
  }
  await check('initial')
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
    'The history scroll area must fill the sidebar ' + gaps,
  )
})
