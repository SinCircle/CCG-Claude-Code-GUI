// node scripts/compact-history-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot, cwd, profile }) => {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const dir = join(dirname(cwd), '.claude', 'projects', 'ccg-test-fixtures')
  assert.equal(realpathSync.native(dir), dir)
  const sessionId = randomUUID()
  const rows = []
  const start = Date.now() - 60000
  let parentUuid = null
  function append(type, fields) {
    const uuid = fields.uuid ?? randomUUID()
    const timestamp = new Date(start + rows.length * 1000).toISOString()
    rows.push({ type, sessionId, cwd, uuid, parentUuid, timestamp, ...fields })
    parentUuid = uuid
    return uuid
  }
  const user = (content, extra) => append('user', { message: { role: 'user', content }, ...extra })
  const assistant = (block) =>
    append('assistant', { message: { role: 'assistant', id: 'msg_' + randomUUID(), content: [block] } })
  const say = (text) => assistant({ type: 'text', text })

  const question = '本次验收检查哪一项？'
  const answer = '检查会话恢复。'
  const before = '帮我检查恢复测试的记录。'
  const detail = '我先查看测试报告。'
  const beforeAnswer = '报告显示，恢复测试通过了 14 项。'
  const after = '一共通过了几项？'
  const afterAnswer = '共通过 14 项。'
  user(question)
  const shared = say(answer)
  user('旧分支请求：改查打包测试。')
  say('旧分支回复：打包测试通过了 9 项。')
  rows.push({ type: 'last-prompt', sessionId, rewound: true, leafUuid: shared })
  parentUuid = shared

  const head = user(before)
  const step = say(detail)
  const id = 'toolu_' + randomUUID()
  const read = assistant({ type: 'tool_use', id, name: 'Read', input: { file_path: 'recovery.txt' } })
  const result = user([{ type: 'tool_result', tool_use_id: id, content: '14 recovery tests passed' }])
  const reply = say(beforeAnswer)
  const tail = append('system', { subtype: 'stop_hook_summary' })

  // A manual compact may point to an absent logical parent. Both preserved
  // tails name a non-rendered system row, one hop past the actual response.
  const anchorUuid = randomUUID()
  append('system', {
    subtype: 'compact_boundary',
    parentUuid: null,
    logicalParentUuid: randomUUID(),
    compactMetadata: {
      trigger: 'manual',
      preTokens: 42000,
      preservedMessages: { uuids: [head, step, read, result, reply, tail] },
      preservedSegment: { headUuid: head, tailUuid: tail, anchorUuid },
    },
  })
  user('内部摘要：只保留恢复测试结果。', { uuid: anchorUuid, isCompactSummary: true })
  user(after)
  say(afterAnswer)
  // Archived CLI conversations have no live result envelopes.
  rows.push({ type: 'custom-title', sessionId, customTitle: '手动压缩后恢复测试记录' })
  writeFileSync(
    join(dir, sessionId + '.jsonl'),
    rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
    {
      flag: 'wx',
    },
  )

  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  const history = page.locator('.history')
  if (!(await history.isVisible())) await page.keyboard.press('Control+h')
  await history.locator('.heading button[title="Refresh"], .heading button[title="刷新"]').click()
  await history.locator('[data-session-id="' + sessionId + '"]').click()
  const timeline = page.locator('.thread .timeline')
  await timeline.getByText(afterAnswer, { exact: true }).waitFor({ timeout: 20000 })
  if (await history.isVisible()) await page.keyboard.press('Control+h')
  await page.mouse.move(2, 2)

  // Check the initial view before expanding anything. Neither final answer
  // belongs inside the process disclosure or the other side of the boundary.
  const visible = await timeline
    .locator(':scope > article .prompt, :scope > article .prose')
    .allInnerTexts()
  assert.deepEqual(
    visible.map((text) => text.trim()),
    [question, answer, before, beforeAnswer, after, afterAnswer],
  )
  const collapsed = timeline.locator(':scope > .process > .summary')
  assert.equal(await collapsed.getAttribute('aria-expanded'), 'false')
  const hidden = /内部摘要|旧分支|stop_hook_summary|compact_boundary/
  assert.doesNotMatch(await timeline.textContent(), hidden)
  await screenshot('compact-history')

  await page.keyboard.press('Control+o')
  await timeline.getByText(detail, { exact: true }).waitFor()
  const tool = timeline.locator('.tool').filter({ hasText: 'recovery.txt' })
  await tool.locator('button.line').click()
  await tool.locator('.data pre').filter({ hasText: '14 recovery tests passed' }).waitFor()
  assert.equal(await timeline.locator('.tool').count(), 1)
  assert.doesNotMatch(await timeline.textContent(), hidden)
  await screenshot('compact-history-expanded')
  console.log('Manual compact kept both replies and the original Read output on the active branch.')
})
