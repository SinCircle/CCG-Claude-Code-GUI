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
    'src/lib/conversation/markdown-incremental-render.test.ts\n  echo done'
  const powershell = 'Get-Content -LiteralPath "' + path + '"\n  Write-Output done'
  const source = readFileSync(file, 'utf8')
    // The shared fixture uses the same instant for every row. A historical
    // process needs a measurable duration before it can be expanded.
    .split('\n')
    .map((line, i) => {
      if (!line) return line
      const row = JSON.parse(line)
      if (row.timestamp) row.timestamp = new Date(Date.parse(row.timestamp) + i * 1000).toISOString()
      return JSON.stringify(row)
    })
    .join('\n')
    .replace('"src/Timeline.svelte"', JSON.stringify(path))
    .replace(
      '"command":"npm run test"',
      '"description":"Run the tests","command":' + JSON.stringify(command),
    )
    .replace(
      '"name":"Grep","input":{"pattern":"scrollTop"}',
      '"name":"PowerShell","input":' + JSON.stringify({ command: powershell }),
    )
  writeFileSync(file, source)
  const model = page.locator('.bar .model .effort')
  await model.waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+h')
  const history = page.locator('.history')
  await history.locator('.session .main').filter({ hasText: '修复窗口恢复' }).first().click()
  await page.locator('.thread .process > .summary').waitFor()
  if (await history.isVisible()) await page.keyboard.press('Control+h')
  const summary = page.locator('.thread .process > .summary').first()
  async function toggleProcess(reverse = false) {
    return summary.evaluate(async (button, reverse) => {
      const frames = []
      const start = performance.now()
      let reversed = false
      const processBody = () => button.parentElement.querySelector(':scope > .process-body')
      button.click()
      do {
        await new Promise(requestAnimationFrame)
        const ms = performance.now() - start
        const body = processBody()
        const height = body?.getBoundingClientRect().height || 0
        const duration = body
          ?.getAnimations()
          .find((a) => a.playState === 'running')
          ?.effect?.getTiming().duration
        frames.push({ ms: Math.round(ms), height: Math.round(height), duration })
        if (reverse && !reversed && ms >= 65) {
          button.click()
          reversed = true
        }
      } while (performance.now() - start < 360)
      return { frames, open: button.getAttribute('aria-expanded'), mounted: !!processBody() }
    }, reverse)
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const opened = await toggleProcess()
  const closed = await toggleProcess()
  const reversed = await toggleProcess(true)
  const end = opened.frames.at(-1).height
  assert.ok(end > 0 && opened.open === 'true')
  for (const { frames } of [opened, closed]) {
    assert.ok(
      frames.some((f) => f.height > 0 && f.height < end && f.duration > 0),
      JSON.stringify(frames),
    )
  }
  for (const result of [closed, reversed]) {
    assert.equal(result.open, 'false')
    assert.equal(result.mounted, false)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const instant = await toggleProcess()
  assert.equal(instant.frames.at(-1).height, end)
  assert.ok(!instant.frames.some((f) => f.duration > 0))
  assert.equal((await toggleProcess()).mounted, false)
  console.log('Disclosure frames', JSON.stringify({ opened, closed, reversed, instant }))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('.composer textarea').focus()
  await page.keyboard.press('Control+o')
  const tools = page.locator('.thread .tool')
  const read = tools.filter({ hasText: 'transcripts' }).first()
  const row = read.locator('.line').first()
  await row.waitFor()
  await row.evaluate((el) =>
    Promise.all(
      el
        .closest('.process-body')
        .getAnimations()
        .map((a) => a.finished),
    ),
  )
  const detail = row.locator('.detail')
  const before = await detail.boundingBox()
  await row.hover()
  await screenshot('read-hover')
  assert.deepEqual(await detail.boundingBox(), before)
  await row.click()
  await read.locator('.data pre').first().waitFor()
  await read.locator('.body').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  const text = await read.innerText()
  assert.equal(text.split('.output').length - 1, 1, 'Path should be visible exactly once')
  assert.equal((await detail.textContent()).trim(), path)
  assert.equal(await read.locator('.body .path').count(), 0)
  assert.ok((await detail.boundingBox()).height > before.height * 1.5)
  assert.ok(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  async function verifyDisclosure(tool) {
    assert.equal(await tool.locator('.tool-row .copy button').count(), 0)
    assert.equal(await tool.locator('.data header button').count(), 1)
    await tool.locator('.body').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    // The transcript can still be scrolling. Measure the whole row in one frame.
    const [arrow, icon, action] = await tool
      .locator('.line')
      .evaluate((row) =>
        [row.querySelector(':scope > .arrow'), row.querySelector(':scope > .icon'), row].map((el) =>
          el.getBoundingClientRect().toJSON(),
        ),
      )
    assert.ok(arrow.width > 0 && icon.width > 0)
    assert.ok(arrow.x >= action.x && arrow.x + arrow.width <= icon.x)
    assert.ok(Math.abs(arrow.y - icon.y) < 0.5)
  }
  await verifyDisclosure(read)
  await read.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await screenshot('read-expanded')
  await row.click()
  assert.equal(await row.getAttribute('aria-expanded'), 'false')
  const bash = tools.filter({ hasText: /Bash/ }).first()
  const line = bash.locator('button.line').first()
  await line.click()
  await bash.locator('.data pre').first().waitFor()
  await verifyDisclosure(bash)
  const shellText = await bash.innerText()
  assert.equal(shellText.split('npm run test').length - 1, 1, 'Shell command should appear once')
  assert.ok(shellText.includes('render.test.ts') && shellText.includes('14 tests passed'))
  async function verifyCommand(tool, selector, expected) {
    const code = tool.locator(selector)
    const wrap = tool.locator('.wrap-toggle')
    assert.equal(await code.textContent(), expected)
    assert.equal(await wrap.getAttribute('aria-pressed'), 'true')
    const layout = () =>
      code.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)))
        const thread = el.closest('.scroll')
        return {
          lines: lines.size,
          excess: el.scrollWidth - el.clientWidth,
          page: thread.scrollWidth - thread.clientWidth,
        }
      })
    const wrapped = await layout()
    assert.ok(wrapped.lines > 2 && wrapped.excess <= 1 && wrapped.page <= 1)
    await wrap.click()
    assert.equal(await wrap.getAttribute('aria-pressed'), 'false')
    const unwrapped = await layout()
    assert.equal(unwrapped.lines, 2)
    assert.ok(unwrapped.excess > 0 && unwrapped.page <= 1)
    assert.ok(
      await code.evaluate((el) => {
        el.scrollLeft = el.scrollWidth
        return el.scrollLeft > 0
      }),
    )
    await wrap.click()
    assert.equal(await wrap.getAttribute('aria-pressed'), 'true')
    assert.equal(await code.textContent(), expected)
    assert.deepEqual(await layout(), wrapped)
    assert.equal(await code.evaluate((el) => el.scrollLeft), 0)
  }
  await verifyCommand(bash, '.command pre', command)
  await bash.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await screenshot('shell-expanded')
  await line.click()
  await page.setViewportSize({ width: 584, height: 720 })
  const ps = tools.filter({ hasText: 'PowerShell' }).first()
  await ps.locator('button.line').click()
  await verifyDisclosure(ps)
  await verifyCommand(ps, '.detail.mono', powershell)
  await ps.locator('button.line').click()
  await row.focus()
  await row.press('Enter')
  await read.locator('.data pre').first().waitFor()
  assert.ok(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.equal((await detail.textContent()).trim(), path)
  await read.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await verifyDisclosure(read)
  await screenshot('read-narrow')
  console.log('Expanded tool rows preserve paths, commands and outputs without duplicates.')
})
