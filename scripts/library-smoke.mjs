// Windows WebView2. Only the desktop-smoke disposable profile and loopback model are used.
import { desktopSmoke } from './desktop-smoke.mjs'
import { randomUUID } from 'node:crypto'
import { writeFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
await desktopSmoke(async ({ page, cwd, screenshot }) => {
  const id = randomUUID()
  const path = join(dirname(cwd), '.claude', 'projects', 'ccg-test-fixtures', id + '.jsonl')
  const rows = []
  let parentUuid = null
  function row(type, content) {
    const uuid = randomUUID()
    const timestamp = new Date(Date.now() - 300000 + rows.length * 1300).toISOString()
    rows.push({
      uuid,
      type,
      parentUuid,
      cwd,
      timestamp,
      sessionId: id,
      message: { role: type, content },
    })
    parentUuid = uuid
  }
  row('user', 'Early fixture')
  row('assistant', [{ type: 'text', text: '正文青柠报表是测试关键字' }])
  row('user', 'Check files')
  row('assistant', [{ type: 'text', text: 'Intermediate progress only' }])
  row('assistant', [
    { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'src/export.ts' } },
  ])
  row('user', [
    { type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'missing database table' },
  ])
  row('assistant', [{ type: 'text', text: 'Error found' }])
  row('user', '请把本次需要对照的运行结果整理成简短的城市清单，按地点分组。')
  row('assistant', [{ type: 'text', text: '已整理城市清单。' + '后面的补充说明比较长。'.repeat(6) }])
  row('user', '城市清单里有重复的吗？')
  row('assistant', [{ type: 'text', text: '城市清单已经去重。' }])
  for (let i = 0; i < 95; i++) {
    row('user', 'Question ' + i)
    row('assistant', [{ type: 'text', text: 'Answer ' + i }])
  }
  const original = rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
  writeFileSync(path, original)
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+k')
  const search = page.locator('.history .searchbox input')
  const current = page.locator('.history [data-session-id="' + id + '"]')
  await current.waitFor()
  const menu = async (name) => {
    await current.click({ button: 'right' })
    await page.locator('[data-action="' + name + '"]').click()
  }
  const processToggle = page.locator('.history .search-process')
  for (const term of ['EXPORT.ts', 'Intermediate progress only', 'missing database table']) {
    await search.fill(term)
    await page.locator('.history .search-status').waitFor({ state: 'hidden' })
    await current.waitFor({ state: 'hidden' })
  }
  await processToggle.click()
  for (const term of ['青柠报表', 'EXPORT.ts', 'missing database table', 'Intermediate progress only']) {
    await search.fill(term)
    await current.locator('.snippet mark').filter({ hasText: term }).waitFor()
    console.log('Cold search found', term, await current.textContent())
  }
  await search.fill('Early fixture')
  await menu('organize')
  const dialog = page.locator('dialog.chat-details')
  await dialog.locator('input').first().fill('明天的任务')
  await dialog.locator('input').last().fill('暂存，笔记, 笔记')
  await dialog.locator('.primary').click()
  await search.fill('#笔记')
  await current.waitFor()
  await page.waitForFunction(() =>
    document.querySelector('.history .session .main')?.textContent.includes('明天的任务'),
  )
  await page.locator('.filter-toggle').click()
  const filters = page.locator('.chat-filters')
  await filters.locator('select').first().selectOption(cwd)
  await filters.locator('select').last().selectOption('暂存')
  await filters.locator('input').first().fill('2099-01-01')
  await current.waitFor({ state: 'hidden' })
  await filters.locator('input').first().fill('2001-01-01')
  await current.waitFor()
  await menu('pin')
  await sleep(380)
  await page.locator('.history .pinned [data-session-id="' + id + '"]').waitFor()
  await menu('archive')
  await sleep(380)
  await page.locator('.archive [data-session-id="' + id + '"]').waitFor()
  await menu('unarchive')
  await sleep(380)
  assert.match(
    await page.locator('.recent-item[data-session-id="' + id + '"]').innerText(),
    /明天的任务/,
  )
  await screenshot('library-filters')
  await page.reload()
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+k')
  await search.fill('明天的任务')
  await current.waitFor()
  assert.match(await current.innerText(), /暂存/)
  assert.equal(readFileSync(path, 'utf8'), original)
  await current.click()
  await page.locator('.earlier').waitFor()
  assert.equal(await page.getByText('正文青柠报表是测试关键字', { exact: true }).count(), 0)
  await page.keyboard.press('Control+f')
  const find = page.locator('.find-chat input')
  await find.fill('青柠报表')
  await page.locator('.thread article.find-target').filter({ hasText: '青柠报表' }).waitFor()
  await sleep(350)
  assert.ok(
    await page
      .locator('.find-target')
      .evaluate(
        (e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom < innerHeight,
      ),
  )
  await screenshot('library-find')
  await find.fill('missing database table')
  await page.waitForFunction(
    () => document.querySelector('.find-chat [aria-live]')?.textContent.trim() === '0',
  )
  await page.locator('.find-chat .search-process').click()
  await page.locator('.tool.find-target').filter({ hasText: 'missing database table' }).waitFor()
  await find.press('Escape')
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await page.keyboard.press('Control+k')
  await search.fill('城市清单')
  const group = current.locator('..')
  await group.locator('.snippet').nth(2).waitFor()
  await page.locator('.history .search-status').waitFor({ state: 'hidden' })
  await sleep(350)
  const previews = group.locator('.snippet')
  assert.equal(await previews.count(), 3)
  assert.ok(
    await previews.evaluateAll((nodes) =>
      nodes.every((node) => {
        const mark = node.querySelector('mark').getBoundingClientRect()
        const box = node.getBoundingClientRect()
        return box.height <= 18 && mark.left >= box.left - 1 && mark.right <= box.right + 1
      }),
    ),
  )
  const originalPreview = await previews.nth(1).elementHandle()
  await group.locator('.extra-hit').first().click()
  const report = page.locator('.thread article.find-target:not(.user)')
  await report.filter({ hasText: '已整理城市清单' }).waitFor()
  await sleep(480)
  assert.equal(await report.evaluate((e) => getComputedStyle(e).boxShadow), 'none')
  assert.match(await page.locator('.find-chat').innerText(), /2 \/ 4/)
  assert.equal(await originalPreview.evaluate((e) => e.isConnected), true)
  await screenshot('library-multiple')
  await group.locator('.extra-hit').last().click()
  const bubble = page.locator('.thread article.user.find-target')
  await bubble.filter({ hasText: '城市清单里有重复的吗' }).waitFor()
  assert.equal(await bubble.evaluate((e) => getComputedStyle(e).boxShadow), 'none')
  assert.match(await page.locator('.find-chat').innerText(), /3 \/ 4/)
  await find.press('Enter')
  await report.filter({ hasText: '城市清单已经去重' }).waitFor()
  assert.match(await page.locator('.find-chat').innerText(), /4 \/ 4/)
  await screenshot('library-last-match')
  // On resume, Claude Code may append its own CLI metadata. All preexisting
  // bytes must remain intact and navigation must not send a new message.
  const after = readFileSync(path, 'utf8')
  assert.ok(after.startsWith(original))
  for (const line of after.slice(original.length).trim().split('\n').filter(Boolean))
    assert.ok(['atis-latch', 'tools-used', 'api-request-route'].includes(JSON.parse(line).type))
  console.log('Tag, pin, archive, filters, reload, pre-render search, nested tool, original OK')
})
