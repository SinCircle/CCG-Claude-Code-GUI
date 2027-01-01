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
  const original =
    "// Keep local notes when applying updates from the shared reporting project.\nexport const text='initial'\n\nexport const formats = [\n" +
    Array.from({ length: 50 }, (_, i) => "  'format-" + i + "',\n").join('') +
    '] // Formats are listed in the order in which they are available to clients.\n'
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
  assert.equal(
    readFileSync(path, 'utf8'),
    original.replace('initial', 'final').replace('format-47', 'web-export'),
  )
  const chip = page.locator('.review-toggle')
  await chip.waitFor()
  console.log('Complete', await page.locator('.thread').innerText())
  assert.equal(await page.locator('.process > .summary').getAttribute('aria-expanded'), 'false')
  await chip.click()
  const panel = page.locator('aside #view-review .review-panel')
  await panel.locator('.file-row').first().waitFor()
  assert.equal(await page.locator('.thread .review-panel,.review-tools .arrow').count(), 0)
  assert.equal(await page.locator('.process > .summary').getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('#tab-review').getAttribute('aria-selected'), 'true')
  assert.equal(await panel.locator('.file-toggle[aria-expanded=false]').count(), 2)
  assert.equal(await panel.locator('.diff-line').count(), 0)
  const createdRow = panel.locator('.file-row').filter({ hasText: 'added.ts' })
  assert.equal((await createdRow.locator('.file-toggle').textContent()).trim(), 'added.ts')
  assert.equal(await createdRow.locator('.stats .plus').textContent(), '+1')
  const row = panel.locator('.file-row').first()
  await row.locator('.file-toggle').hover()
  const reachable = await row.evaluate((header) =>
    ['.document-path', '.open-file', '.undo'].map((selector) => {
      const item = header.querySelector(selector)
      const { x, y, width, height } = item.getBoundingClientRect()
      return item.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    }),
  )
  assert.deepEqual(reachable, [true, true, true])
  const stats = await row.locator('.stats').boundingBox()
  await page.mouse.move(stats.x + stats.width / 2, stats.y + stats.height / 2)
  await page.waitForFunction(() => {
    const row = document.querySelector('.review-panel .file-row')
    return (
      row?.querySelector('.file-toggle:hover') &&
      getComputedStyle(row).backgroundColor !== getComputedStyle(row.parentElement).backgroundColor
    )
  })
  await sleep(180)
  await panel.locator('.review-body').screenshot({ path: '.qa/changes-collapsed.png' })
  await page.mouse.click(stats.x + stats.width / 2, stats.y + stats.height / 2)
  await row.locator('.file-toggle[aria-expanded=true]').waitFor()
  assert.equal(await panel.locator('.file-toggle[aria-expanded=false]').count(), 1)
  await row.locator('.file-toggle').press('Space')
  await panel.locator('.detail').waitFor({ state: 'detached' })
  await panel.locator('.fold-files').click()
  await panel.locator('.diff-line .hljs-keyword').first().waitFor()
  assert.deepEqual(await panel.locator('.review-toolbar .stats span').allTextContents(), ['+3', '−2'])
  assert.equal(await panel.locator('.wrap-toggle').getAttribute('aria-pressed'), 'false')
  assert.equal(await panel.locator('.review-file').count(), 2)
  console.log('Review', await panel.innerText())
  await screenshot('changes-open')
  assert.equal(await panel.locator('.file-row').count(), 2)
  // Both files are open in the panel. Verify each diff independently.
  const editedFile = panel.locator('section').filter({ hasText: 'export.ts' })
  const addedFile = panel.locator('section').filter({ hasText: 'added.ts' })
  assert.equal(await editedFile.locator('.diff-line.del').count(), 2)
  assert.equal(await editedFile.locator('.diff-line.add').count(), 2)
  assert.equal(await editedFile.locator('.hunk').count(), 2)
  assert.equal(await editedFile.locator('.change-nav span').innerText(), '1/2')
  assert.equal(await addedFile.locator('.change-nav').count(), 0)
  assert.equal(await editedFile.locator('.diff-line.add code').last().textContent(), "  'web-export',")
  assert.equal(await addedFile.locator('.diff-line.add').count(), 1)
  assert.equal(await addedFile.locator('.diff-line.del').count(), 0)
  for (const [kind, value] of [
    ['del', 'initial'],
    ['add', 'final'],
  ]) {
    const code = editedFile.locator('.diff-line.' + kind + ' code').first()
    assert.equal(await code.textContent(), "export const text='" + value + "'")
    const changed = (await code.locator('mark').allTextContents()).join('')
    assert.ok(changed.length > 0 && changed.length < value.length, changed)
  }
  assert.match(await panel.innerText(), /initial/)
  assert.doesNotMatch(await panel.innerText(), /middle/)
  const hunks = editedFile.locator('.hunk')
  const gap = editedFile.locator('.gap')
  // The fold should occupy one line even when the preceding hunk scrolls.
  const checkSpacing = async () => {
    const [above, height, below, row] = await gap.evaluate((el) => {
      const previous = el.previousElementSibling
        .querySelector('.diff-line:last-child')
        .getBoundingClientRect()
      const next = el.nextElementSibling.querySelector('.diff-line:first-child').getBoundingClientRect()
      const fold = el.getBoundingClientRect()
      return [fold.top - previous.bottom, fold.height, next.top - fold.bottom, next.height]
    })
    assert.ok(
      Math.abs(above) < 1 && Math.abs(below) < 1 && Math.abs(height - row) < 1,
      JSON.stringify({ above, height, below, row }),
    )
  }
  await checkSpacing()
  const offsets = () => hunks.evaluateAll((nodes) => nodes.map((node) => node.scrollLeft))
  assert.ok(
    await hunks.evaluateAll((nodes) => nodes.every((node) => node.scrollWidth > node.clientWidth)),
  )
  await hunks.first().hover()
  const checkEdges = async () => {
    const gaps = await panel.locator('.hunks').evaluateAll((files) =>
      files.map((file) => {
        const first = file.firstElementChild
        const last = file.lastElementChild
        const start = (first.querySelector('.diff-line') ?? first).getBoundingClientRect()
        const end = (last.querySelector('.diff-line:last-child') ?? last).getBoundingClientRect()
        const bounds = file.getBoundingClientRect()
        return [start.top - bounds.top, bounds.bottom - end.bottom]
      }),
    )
    assert.equal(gaps.length, 2)
    assert.ok(
      gaps.flat().every((gap) => Math.abs(gap) < 0.01),
      JSON.stringify(gaps),
    )
  }
  await checkEdges()
  assert.ok(
    await hunks.evaluateAll((nodes) =>
      nodes.every((node) => getComputedStyle(node).scrollbarWidth === 'none'),
    ),
  )
  await hunks.first().evaluate((node) => {
    node.scrollLeft = 60
  })
  const [left, right] = await offsets()
  assert.ok(left > 0 && right === 0)
  await panel.locator('.wrap-toggle').click()
  assert.deepEqual(await offsets(), [0, 0])
  await checkEdges()
  await checkSpacing()
  await panel.locator('.wrap-toggle').click()
  const visible = await editedFile.locator('.diff-line').count()
  await gap.locator('.reveal').click()
  assert.equal(await editedFile.locator('.diff-line').count(), visible + 40)
  await checkSpacing()
  await gap.locator('.icon').click()
  assert.equal(await editedFile.locator('.diff-line').count(), visible)
  await editedFile.locator('.file-toggle').click()
  await editedFile.locator('.hunks').waitFor({ state: 'detached' })
  assert.equal(await addedFile.locator('.diff-line.add').count(), 1)
  await panel.locator('.fold-files').click()
  await addedFile.locator('.hunks').waitFor({ state: 'detached' })
  await panel.locator('.fold-files').click()
  await editedFile.locator('.diff-line.add').first().waitFor()
  await editedFile.locator('.change-nav button').last().click()
  assert.equal(await editedFile.locator('.change-nav span').innerText(), '2/2')
  assert.equal(await editedFile.locator('.target .num').innerText(), '52')
  await editedFile.locator('.open-file').click()
  await page.locator('.document-source[data-target-line="52"]').waitFor()
  await page.locator('aside .tab.active .close-tab').click()
  await page.locator('#tab-review').click()
  await editedFile.locator('.change-nav button').first().click()
  assert.equal(await editedFile.locator('.target .num').innerText(), '2')
  await input.fill('Existing draft')
  await page.locator('aside .expand-panel').click()
  await editedFile.locator('.diff-line.add').first().click()
  await page.locator('aside:not(.expanded)').waitFor()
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
  assert.equal(edited.calls.length, 3)
  const revert = () => invoke('undo_change', { id, calls, token: edited.token })
  writeFileSync(path, 'external edit')
  await assert.rejects(revert)
  assert.equal(readFileSync(path, 'utf8'), 'external edit')
  assert.equal((await inspect()).find((f) => f.path === edited.path).status, 'conflict')
  await panel.locator('.refresh').click()
  await editedFile.locator('.note').waitFor()
  const spacing = await editedFile.locator('.note').evaluate((note) => {
    const text = document.createRange()
    text.selectNodeContents(note.lastChild)
    const label = text.getBoundingClientRect()
    const first = note.nextElementSibling.firstElementChild.getBoundingClientRect()
    return [label.top - note.getBoundingClientRect().top, first.top - label.bottom]
  })
  assert.ok(Math.abs(spacing[0] - spacing[1]) <= 1, JSON.stringify(spacing))
  assert.equal(await editedFile.locator('.undo').count(), 0)
  writeFileSync(path, edited.after)
  await revert()
  assert.equal(readFileSync(path, 'utf8'), original)
  await assert.rejects(revert)
  console.log('safe undo OK')
  await page.locator('[data-close="review"]').click()
  await panel.waitFor({ state: 'detached' })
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
