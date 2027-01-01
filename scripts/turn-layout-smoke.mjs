// Inspect grouped prompts, tool rows and short Chinese table headings in WebView2.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot, cwd, profile }) => {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const dir = join(dirname(cwd), '.claude', 'projects', 'ccg-test-fixtures')
  const file = readdirSync(dir)
    .filter((n) => n.endsWith('.jsonl'))
    .map((n) => join(dir, n))
    .find((f) => readFileSync(f, 'utf8').includes('src/Timeline.svelte'))
  assert.ok(file)
  assert.equal(realpathSync.native(file), file)
  const label = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((r) => r.type === 'custom-title')
  const name = 'project-performance-investigation.md'
  const path = join(cwd, name)
  const rows = []
  let parentUuid = null
  const at = Date.now() - 5 * 60 * 1000
  function row(role, content, seconds, priority) {
    const uuid = randomUUID()
    rows.push({
      uuid,
      parentUuid,
      cwd,
      sessionId: label.sessionId,
      type: role,
      priority,
      timestamp: new Date(at + seconds * 1000).toISOString(),
      message: { role, content },
    })
    parentUuid = uuid
  }
  const prose = (text) => [{ type: 'text', text }]
  row('user', '请整理本次测试的结果', 0)
  row('assistant', prose('我会把判断依据和示例写入报告。'), 2)
  row('user', '也请附上本次测试使用的判断标准', 6, 'next')
  row(
    'assistant',
    [
      {
        type: 'tool_use',
        name: 'Write',
        id: 'toolu_report',
        input: { file_path: path, content: '# 示例报告\n\n内容示例。' },
      },
    ],
    27,
  )
  row('user', [{ type: 'tool_result', tool_use_id: 'toolu_report', content: 'Created' }], 32)
  row(
    'assistant',
    prose(
      [
        '**先看响应时间。** 这份示例把观察指标和判断方法放在一起，便于对照不同时间段内的表现。',
        '',
        '| 维度 | 观察指标 |',
        '| --- | --- |',
        '| 响应时间 | 比较启动、恢复会话等各个场景的响应时间，记录首次操作的耗时，并留意数据随观察时间的变化。 |',
        '| 内存占用 | 对比不同长度的会话，查看反复打开同一项目时内存是否保持稳定。 |',
        '',
        '## 记录方式',
        '',
        '- 选择相同长度的时间段。',
        '- 记录每次发布时的渠道和主题。',
      ].join('\n'),
    ),
    41,
  )
  writeFileSync(file, [...rows, label].map((r) => JSON.stringify(r)).join('\n') + '\n')
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+,')
  await page.getByText('English', { exact: true }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+h')
  const history = page.locator('.history')
  await history.locator('.session .main').filter({ hasText: label.customTitle }).first().click()
  const timeline = page.locator('.thread .timeline')
  const summary = timeline.locator('.process > .summary')
  await summary.waitFor()
  if (await history.isVisible()) await page.keyboard.press('Control+h')
  await page.mouse.move(2, 2)
  const measure = async (id) => {
    await page.locator('.surface .scroll').evaluate((el) => (el.scrollTop = 0))
    await screenshot(id)
    const data = await timeline.evaluate((root) => {
      const rect = (node) => node.getBoundingClientRect()
      const [first, last] = Array.from(root.querySelectorAll(':scope > article.user .prompt'), rect)
      const process = rect(root.querySelector(':scope > .process'))
      const prose = root.querySelector(':scope > article .prose')
      const answer = rect(prose.firstElementChild)
      const table = prose.querySelector('table')
      return {
        between: last.top - first.bottom,
        work: process.top - last.bottom,
        answer: answer.top - process.bottom,
        lines: [...table.querySelectorAll('tbody tr td:first-child')].map((td) => {
          const range = document.createRange()
          range.selectNodeContents(td.querySelector('.table-cell') || td)
          return range.getClientRects().length
        }),
        overflow: table.scrollWidth - table.clientWidth,
        end: rect(prose).bottom - rect(prose.lastElementChild).bottom,
      }
    })
    console.log(id, data)
    return data
  }
  const wide = await measure('turn-layout')
  await page.keyboard.press('Control+o')
  const line = timeline.locator('button.line').filter({ has: page.locator('[data-tool="Write"]') })
  await line.waitFor()
  assert.equal((await line.innerText()).trim(), name)
  assert.equal(await line.getAttribute('title'), path)
  assert.equal(await line.getAttribute('aria-label'), 'Write ' + name)
  const geometry = () =>
    line.evaluate((button) => {
      const group = button.closest('section').querySelector('.summary')
      function stats(el, selector) {
        const detail = el.querySelector(selector)
        const style = getComputedStyle(detail)
        const icon = el.querySelector('.tool-icon').getBoundingClientRect()
        const box = el.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(detail)
        const rect = text.getBoundingClientRect()
        return {
          height: box.height,
          iconY: icon.y + icon.height / 2 - box.y,
          textY: rect.y + rect.height / 2 - box.y,
          font: style.fontFamily,
          size: style.fontSize,
          lineHeight: style.lineHeight,
          weight: style.fontWeight,
        }
      }
      return [stats(group, '.label'), stats(button, '.detail')]
    })
  const [group, detail] = await geometry()
  console.log('Write row', detail)
  assert.deepEqual(detail, group)
  await line.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await screenshot('write-row')
  await line.hover()
  assert.deepEqual(await geometry(), [group, detail])
  await line.click()
  assert.equal((await line.locator('.detail').textContent()).trim(), path)
  await timeline.locator('.tool .data header button').waitFor()
  assert.equal(await timeline.locator('.tool-row .copy button').count(), 0)
  await line.click()
  await summary.click()
  await page.mouse.move(2, 2)
  await page.setViewportSize({ width: 510, height: 760 })
  const narrow = await measure('turn-layout-narrow')
  for (const data of [wide, narrow]) {
    assert.ok(data.between >= 6 && data.between <= 10)
    assert.ok(data.work >= 14 && data.work <= 21)
    assert.ok(data.answer >= 10 && data.answer <= 17)
    assert.deepEqual(data.lines, [1, 1])
    assert.equal(data.overflow, 0)
    assert.ok(Math.abs(data.end) < 0.1)
  }
  // A one-file review opens directly. A manual collapse survives a recheck.
  await timeline.locator('.review-toggle').click()
  const review = page.locator('#view-review .review-panel')
  const fileToggle = review.locator('.file-toggle')
  await review.locator('.detail').waitFor()
  assert.equal(await fileToggle.getAttribute('aria-expanded'), 'true')
  await fileToggle.click()
  await review.locator('.detail').waitFor({ state: 'detached' })
  await review.locator('.refresh').click()
  await page.locator('#view-review .review-panel[aria-busy=false]').waitFor()
  assert.equal(await fileToggle.getAttribute('aria-expanded'), 'false')
  await page.locator('[data-close="review"]').click()
  await review.waitFor({ state: 'detached' })
  // WebView2 can deliver a final scroll event to the outgoing feed after
  // Svelte has cleared its element binding. Exercise that order explicitly.
  const oldFeed = await page.locator('.surface .scroll').elementHandle()
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  assert.equal(await oldFeed.evaluate((el) => el.isConnected), false)
  await oldFeed.evaluate((el) => el.dispatchEvent(new Event('scroll')))
  await oldFeed.dispose()
  await page.locator('.composer textarea').focus()
})
