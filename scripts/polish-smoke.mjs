// Windows: node scripts/polish-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot, cwd, profile }) => {
  const model = page.locator('.composer .bar .model')
  const mode = page.locator('.composer .bar .mode')
  const options = page.locator('.composer .floating button.option')
  async function ready() {
    await page.locator('.composer .model[aria-busy="false"]').waitFor({ timeout: 25000 })
    await model
      .locator('.ellipsis')
      .filter({ hasText: /^Sonnet \d+\.\d+/ })
      .waitFor({ timeout: 25000 })
    await model
      .locator('.effort')
      .filter({ hasText: /Medium|High|中|高/ })
      .waitFor()
    assert.doesNotMatch(await model.innerText(), /Setting up|正在初始化/)
  }

  async function checkSetup(zh) {
    const setup = await model.getAttribute('title')
    // The isolated project's sonnet alias resolves through the installed CLI.
    const expected = (await model.locator('.ellipsis').textContent()).trim()
    // Attach before opening a fresh workspace. The first CLI might already
    // be running by the time WebView2 accepts the debugging connection.
    await model.evaluate((previous) => {
      const labels = []
      const observer = new MutationObserver(() => {
        const current = document.querySelector('.composer .bar .model')
        if (!current || current === previous) return
        const label = current.querySelector('.ellipsis').textContent.trim()
        if (labels.at(-1) !== label) labels.push(label)
      })
      observer.observe(document.querySelector('main'), {
        childList: true,
        subtree: true,
        characterData: true,
      })
      window.readModelLabels = () => {
        observer.disconnect()
        return labels
      }
    })
    await page.keyboard.press('Control+n')
    await page.locator('.composer .model[aria-busy="true"]').waitFor()
    assert.equal(await model.getAttribute('title'), setup)
    assert.equal(await model.locator('.effort').count(), 1)
    // Capture immediately. The normal screenshot helper waits for animations.
    if (!zh) await page.screenshot({ path: '.qa/setup.png', scale: 'device' })
    await ready()
    const labels = await page.evaluate(() => window.readModelLabels())
    assert.deepEqual(labels, [expected])
  }

  async function checkPermissions(zh) {
    await mode.click()
    await options.nth(5).waitFor()
    await page.mouse.move(2, 2)
    await screenshot(zh ? 'permissions-zh' : 'permissions')
    const rows = await options.evaluateAll((buttons) =>
      buttons.map((button) => {
        const block = button.querySelector(':scope > div')
        const text = block.getBoundingClientRect()
        const detail = block.querySelector('small').getBoundingClientRect()
        const icon = button.querySelector(':scope > svg.mode-icon').getBoundingClientRect()
        const check = button.querySelector(':scope > svg:not(.mode-icon)')?.getBoundingClientRect()
        const offset = (rect) => (rect.top + rect.bottom - text.top - text.bottom) / 2
        return {
          label: block.innerText,
          selected: button.getAttribute('aria-pressed') === 'true',
          separateLines: detail.top > text.top && detail.height > 0,
          ordered: icon.right <= text.left && (!check || check.left >= text.right),
          left: offset(icon),
          right: check ? offset(check) : null,
        }
      }),
    )
    assert.equal(rows.length, 6)
    assert.equal(rows.filter((row) => row.selected).length, 1)
    assert.match(rows.find((row) => row.selected).label, zh ? /^默认权限/ : /^Default/)
    for (const row of rows) {
      const reason = JSON.stringify(row)
      assert.ok(row.separateLines && row.ordered, reason)
      assert.ok(Math.abs(row.left) <= 0.5, reason)
      assert.equal(row.right !== null, row.selected, reason)
      if (row.selected) assert.ok(Math.abs(row.right) <= 0.5, reason)
    }
    await page.keyboard.press('Escape')
    await options.first().waitFor({ state: 'hidden' })
  }

  await ready()
  for (const zh of [false, true]) {
    await page.keyboard.press('Control+,')
    await page.getByText(zh ? '简体中文' : 'English', { exact: true }).click()
    await page.keyboard.press('Escape')
    await page.mouse.move(2, 2)
    await checkSetup(zh)
    await checkPermissions(zh)
  }

  // Move one ordinary session across the 72-hour boundary in this test's
  // isolated profile only, leaving the other projects and their ordering intact.
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const fixtures = join(cwd, '..', '.claude', 'projects', 'ccg-test-fixtures')
  const title = '统一暗色主题的代码高亮'
  const file = readdirSync(fixtures)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => join(fixtures, name))
    .find((path) => readFileSync(path, 'utf8').includes(title))
  assert.ok(file)
  const old = new Date(Date.now() - 96 * 3600000)
  // History is ordered by the last chat message, not by metadata writes.
  assert.equal(realpathSync.native(file), file)
  const row = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(row.type, 'user')
  row.timestamp = old.toISOString()
  writeFileSync(file, JSON.stringify(row) + '\n')
  utimesSync(file, old, old)
  await page.keyboard.press('Control+h')
  const history = page.locator('.history')
  const more = history.locator('.more[data-older^="old/"]')
  const entry = history.getByText(title, { exact: true })
  await more.waitFor()
  assert.equal(await entry.count(), 0)
  assert.equal(await more.innerText(), '显示更多')
  await screenshot('history-older')
  await more.click()
  await entry.waitFor()
  assert.equal(await more.innerText(), '收起')
  assert.equal(await more.getAttribute('aria-expanded'), 'true')
  await more.click()
  await entry.waitFor({ state: 'hidden' })
  assert.equal(await more.getAttribute('aria-expanded'), 'false')
  await page.keyboard.press('Control+,')
  await page.getByText('English', { exact: true }).click()
  await page.keyboard.press('Escape')
  assert.equal(await more.innerText(), 'Show more')
  assert.equal(await history.locator('[data-older=projects]').innerText(), 'Show more projects')
  assert.equal(await more.locator('svg,span').count(), 0)
  await page.mouse.move(2, 2)
  await screenshot('history-more')
  await more.click()
  await entry.waitFor()
  assert.equal(await more.innerText(), 'Show less')
  await page.mouse.move(2, 2)
  await screenshot('history-less')
  await more.click()
  await page.keyboard.press('Control+h')
  await history.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.toast').count(), 0)
})
