// Windows: node scripts/sidebar-stability-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot }) => {
  const input = page.locator('.composer textarea')
  const history = page.locator('.history')
  const list = history.locator('.items')
  const rows = list.locator('.session .main')
  const row = (title) => rows.filter({ has: page.getByText(title, { exact: true }) })
  const active = list.locator('.session.active .main[aria-current="page"]')
  const draft = (entry) => entry.locator('.state.draft[aria-label="草稿"] svg')
  const existingTitle = '修复窗口恢复时的滚动位置'
  const existing = row(existingTitle)
  const first = '先检查窗口恢复'
  const revised = first + '，再检查滚动。'
  const followup = '请把检查结果整理成清单。'
  const submitted = '可以再检查一下滚动条的边缘吗？'

  async function ready() {
    await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
    await history.locator('.heading button[title="刷新"]:not([aria-disabled="true"])').waitFor()
  }
  async function type(text) {
    const before = await input.inputValue()
    await input.press('Control+End')
    for (const ch of text) {
      await page.keyboard.insertText(ch)
      await sleep(30)
    }
    assert.equal(await input.inputValue(), before + text)
  }
  async function clear() {
    await input.press('Control+a')
    await input.press('Backspace')
    assert.equal(await input.inputValue(), '')
  }
  async function unchanged(reason, edit) {
    await ready()
    await input.focus()
    // A final screenshot or text comparison would miss a row that briefly
    // changed and reverted. Include title attributes, status icons and order.
    const observer = await list.evaluateHandle((root) => {
      const before = root.outerHTML
      const changes = []
      const watch = new MutationObserver((records) => {
        for (const record of records) {
          if (changes.length < 8)
            changes.push([record.type, record.attributeName, record.target.nodeName])
        }
      })
      watch.observe(root, { childList: true, subtree: true, attributes: true, characterData: true })
      return () => {
        watch.disconnect()
        return { attached: root.isConnected, identical: before === root.outerHTML, changes }
      }
    })
    await edit()
    await sleep(500)
    const result = await observer.evaluate((finish) => finish())
    await observer.dispose()
    assert.deepEqual(result, { attached: true, identical: true, changes: [] }, reason)
  }
  async function restore(title, text) {
    await row(title).click()
    await active.filter({ has: page.getByText(title, { exact: true }) }).waitFor()
    await ready()
    assert.equal(await input.inputValue(), text)
  }

  await input.waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+,')
  await page.getByText('简体中文', { exact: true }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+h')
  await existing.waitFor()
  assert.equal(await rows.locator('time').count(), 0)
  // The real CLI can append bookkeeping on --resume, with no new message.
  // Refresh from disk to check the index as well as the selected row.
  const older = '工具调用分组与增量渲染'
  const listTimes = () =>
    page.evaluate(async () =>
      (await window.__TAURI_INTERNALS__.invoke('list_sessions', { cwd: null })).map(
        ({ id, updated }) => [id, updated],
      ),
    )
  const before = await listTimes()
  await restore(older, '')
  await page.keyboard.press('F5')
  await ready()
  assert.deepEqual(await listTimes(), before, 'Opening a session changed history timestamps or order')
  assert.equal(await active.innerText(), older)
  await history.locator('[data-mode=recents]').click()
  assert.equal(await active.innerText(), older)
  assert.equal(await rows.locator('time').count(), 0)
  assert.equal(await rows.first().locator('.ellipsis').innerText(), existingTitle)
  await screenshot('sidebar-open-history')
  await history.locator('[data-mode=projects]').click()
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await ready()
  assert.deepEqual(await listTimes(), before, 'Leaving a session changed its activity time')
  const originalCount = await rows.count()
  await unchanged('Typing into an empty conversation changed history', () => type(first))
  await unchanged('Clearing a new prompt changed history', clear)
  await unchanged('Retyping a new prompt changed history', () => type(first))
  assert.equal(await row(first).count(), 0)
  await screenshot('sidebar-typing')

  await page.keyboard.press('Control+n')
  await draft(row(first)).waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await rows.count(), originalCount + 1)
  await restore(first, first)
  await unchanged('Continuing a restored draft changed its title or state', () =>
    type(revised.slice(first.length)),
  )
  assert.equal(await row(revised).count(), 0)

  await restore(existingTitle, '')
  await draft(row(revised)).waitFor()
  assert.equal(await existing.innerText(), existingTitle)
  assert.equal(await draft(existing).count(), 0)
  await unchanged('Typing a follow-up added a draft indicator', () => type(followup))
  await unchanged('Clearing a follow-up changed history', clear)
  await unchanged('Retyping a follow-up changed history', () => type(followup))
  await screenshot('sidebar-followup')

  await restore(revised, revised)
  await draft(existing).waitFor()
  await unchanged('Clearing the restored draft removed its row', clear)
  await unchanged('The unsent replacement leaked into history', () => type(submitted))
  assert.equal(await row(submitted).count(), 0)
  await input.press('Enter')
  const sent = row(submitted)
  await sent.locator('.state.running').waitFor()
  await page
    .locator('.thread')
    .getByText('主任务已完成，测试记录已经整理好了。')
    .waitFor({ timeout: 20000 })
  await sent.locator('.state.running').waitFor({ state: 'detached' })
  assert.equal(await sent.getAttribute('aria-current'), 'page')
  assert.match(await sent.getAttribute('data-session-id'), /^[\da-f-]{36}$/i)
  assert.equal(await draft(sent).count(), 0)
  assert.equal(await row(revised).count(), 0)
  assert.equal(await row(first).count(), 0)
  assert.equal(
    await rows.count(),
    originalCount + 1,
    'Sending should replace the draft, not duplicate it',
  )
  await draft(existing).waitFor()
  await restore(existingTitle, followup)
  await unchanged('Editing an existing session after restoring its draft changed history', () =>
    type('谢谢。'),
  )
  assert.equal(await page.locator('.toast').count(), 0)
})
