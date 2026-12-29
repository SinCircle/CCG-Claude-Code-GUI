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
  row('assistant', [
    { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'src/export.ts' } },
  ])
  row('user', [
    { type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'missing database table' },
  ])
  row('assistant', [{ type: 'text', text: 'Error found' }])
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
  for (const term of ['青柠报表', 'EXPORT.ts', 'missing database table']) {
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
  await page.locator('.tool.find-target').filter({ hasText: 'missing database table' }).waitFor()
  await find.press('Escape')
  assert.equal(readFileSync(path, 'utf8'), original)
  console.log('Tag, pin, archive, filters, reload, pre-render search, nested tool, original OK')
})
