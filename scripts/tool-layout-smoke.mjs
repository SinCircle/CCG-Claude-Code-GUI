// Check the actual WebView layout using the isolated desktop harness.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot, cwd, profile }) => {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const dir = join(dirname(cwd), '.claude', 'projects', 'ccg-test-fixtures')
  const file = readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => join(dir, name))
    .find((path) => readFileSync(path, 'utf8').includes('src/Timeline.svelte'))
  assert.ok(file)
  assert.equal(realpathSync.native(file), file)
  const path =
    'C:\\Workspace\\projects\\conversation-tests\\fixtures\\webview\\' +
    'transcripts\\c1200dc9-1d71-4630-bbb5-bd42747aad47\\tasks\\' +
    'local-project-regression-results-041.output'
  const command =
    'npm run test -- --reporter=verbose ' +
    'src/lib/conversation/scrolling/session-restore.test.ts ' +
    'src/lib/conversation/markdown-incremental-render.test.ts'
  const source = readFileSync(file, 'utf8')
    .replace('"src/Timeline.svelte"', JSON.stringify(path))
    .replace('"npm run test"', JSON.stringify(command))
  writeFileSync(file, source)
  const model = page.locator('.bar .model .effort')
  await model.waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+h')
  const history = page.locator('.history')
  await history.locator('.session .main').filter({ hasText: '修复窗口恢复' }).first().click()
  await page.locator('.thread .process > .summary').waitFor()
  if (await history.isVisible()) await page.keyboard.press('Control+h')
  await page.keyboard.press('Control+o')
  const tools = page.locator('.thread .tool')
  const read = tools.filter({ hasText: 'transcripts' }).first()
  const row = read.locator('.line').first()
  await row.waitFor()
  const detail = row.locator('.detail')
  const before = await detail.boundingBox()
  await row.hover()
  await screenshot('read-hover')
  assert.deepEqual(await detail.boundingBox(), before)
  await row.click()
  await read.locator('.data pre').first().waitFor()
  const text = await read.innerText()
  assert.equal(text.split('.output').length - 1, 1, 'Path should be visible exactly once')
  assert.equal((await detail.textContent()).trim(), path)
  assert.equal(await read.locator('.body .path').count(), 0)
  assert.ok((await detail.boundingBox()).height > before.height * 1.5)
  assert.ok(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await read.locator('.tool-row .copy button').waitFor()
  await read.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await screenshot('read-expanded')
  await row.click()
  assert.equal(await row.getAttribute('aria-expanded'), 'false')
  const bash = tools.filter({ hasText: /Bash/ }).first()
  const line = bash.locator('button.line').first()
  await line.click()
  await bash.locator('.data pre').first().waitFor()
  const shellText = await bash.innerText()
  assert.equal(shellText.split('npm run test').length - 1, 1, 'Shell command should appear once')
  assert.ok(shellText.includes('render.test.ts') && shellText.includes('14 tests passed'))
  await bash.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await screenshot('shell-expanded')
  await line.click()
  await page.setViewportSize({ width: 584, height: 720 })
  await row.focus()
  await row.press('Enter')
  await read.locator('.data pre').first().waitFor()
  assert.ok(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.equal((await detail.textContent()).trim(), path)
  await read.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await screenshot('read-narrow')
  console.log('Expanded tool rows preserve paths, commands and outputs without duplicates.')
})
