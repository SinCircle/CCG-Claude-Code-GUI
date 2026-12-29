// Windows WebView2. Only the desktop-smoke disposable profile and loopback model are used.
import { desktopSmoke } from './desktop-smoke.mjs'
import { writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
await desktopSmoke(async ({ page, screenshot, cwd }) => {
  const input = page.locator('.composer textarea')
  const ready = () => page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await ready()
  const path = join(cwd, 'export.ts')
  const original = "// working copy\nexport const text='initial'\n"
  writeFileSync(path, original)
  await input.fill('CCG_REVIEW_CASE 检查导出')
  await input.press('Enter')
  for (let i = 0; i < 150; i++) {
    if (await page.getByText('青柠报表已经更新。', { exact: true }).isVisible()) break
    const prompt = page.getByRole('button', { name: /^(允许一次|Allow once)$/ })
    if (await prompt.isVisible()) await prompt.click()
    await sleep(200)
  }
  await page.getByText('青柠报表已经更新。', { exact: true }).waitFor()
  await sleep(600)
  assert.equal(readFileSync(path, 'utf8'), original.replace('initial', 'final'))
  const chip = page.locator('.review-toggle')
  await chip.waitFor()
  console.log('Complete', await page.locator('.thread').innerText())
  assert.equal(await page.locator('.process > .summary').getAttribute('aria-expanded'), 'false')
  await chip.click()
  const panel = page.locator('.review-panel')
  await panel.locator('.file-row').first().waitFor()
  console.log('Review', await panel.innerText())
  await screenshot('changes-open')
  assert.equal(await panel.locator('.file-row').count(), 2)
  assert.equal(await panel.locator('.diff-line.del').count(), 1)
  assert.equal(await panel.locator('.diff-line.add').count(), 1)
  assert.match(await panel.innerText(), /initial/)
  assert.doesNotMatch(await panel.innerText(), /middle/)
  await input.fill('Existing draft')
  await panel.locator('.diff-line.add').click()
  assert.match(
    await page.locator('.composer [data-quote-ref]').getAttribute('title'),
    /export.ts:2\s+.*final/,
  )
  console.log('Quoted', await input.inputValue())
  const id = await page.evaluate(() =>
    window.__TAURI_INTERNALS__
      .invoke('list_sessions', { cwd: null })
      .then((list) => list.find((s) => s.title.includes('CCG_REVIEW_CASE'))?.id),
  )
  console.log('current', id)
  assert.ok(id)
  const calls = eventsFor(cwd, id)
  const invoke = (cmd, payload) =>
    page.evaluate(([name, args]) => window.__TAURI_INTERNALS__.invoke(name, args), [cmd, payload])
  const inspect = () => invoke('review_changes', { id, calls })
  const review = await inspect()
  const edited = review.find((f) => f.path.endsWith('export.ts'))
  assert.equal(edited.path.toLowerCase(), path.toLowerCase())
  assert.equal(edited.status, 'ready')
  assert.equal(edited.calls.length, 2)
  const revert = () => invoke('undo_change', { id, calls, token: edited.token })
  writeFileSync(path, 'external edit')
  await assert.rejects(revert)
  assert.equal(readFileSync(path, 'utf8'), 'external edit')
  assert.equal((await inspect()).find((f) => f.path === edited.path).status, 'conflict')
  writeFileSync(path, edited.after)
  await revert()
  assert.equal(readFileSync(path, 'utf8'), original)
  await assert.rejects(revert)
  console.log('safe undo OK')
  await chip.click()
  await page.keyboard.press('Control+f')
  const find = page.locator('.find-chat input')
  await page.locator('.find-chat .search-process').click()
  await find.fill('export.ts')
  await page.locator('.thread .tool.find-target').waitFor()
  console.log('located', await page.locator('.find-chat').innerText())
  await find.press('Escape')
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await page.keyboard.press('Control+k')
  const search = page.locator('.history .searchbox input')
  for (const term of ['青柠报表', 'export.ts']) {
    await search.fill(term)
    if (term === 'export.ts') await page.locator('.history .search-process').click()
    await page.locator('.history .snippet mark').filter({ hasText: term }).first().waitFor()
    console.log(term, await page.locator('.history .snippet').first().innerText())
  }
  const result = page
    .locator('.history .session')
    .filter({ hasText: 'export.ts' })
    .first()
    .locator('.main')
  await result.click()
  await page.locator('.thread .tool.find-target').waitFor()
  await screenshot('search-export')
  await find.press('Escape')
  assert.match(await input.inputValue(), /Existing draft/)
  await page.reload()
  await ready()
  await page.locator('.thread .review-toggle').waitFor()
  assert.match(await input.inputValue(), /Existing draft/)
  console.log('restored quote', await input.inputValue())
})
function eventsFor(cwd, id) {
  const root = join(dirname(cwd), '.claude', 'projects')
  const record = readdirSync(root, { recursive: true }).find((f) => f.endsWith(id + '.jsonl'))
  const events = readFileSync(join(root, record), 'utf8').trim().split('\n').map(JSON.parse)
  return events
    .filter((e) => e.type === 'assistant')
    .flatMap((e) => e.message.content)
    .filter((b) => ['Edit', 'Write'].includes(b.name))
    .map((b) => b.id)
}
