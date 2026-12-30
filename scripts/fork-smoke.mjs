// Use the real CLI and an isolated project with the desktop suite's local test API.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, cwd, screenshot }) => {
  const input = page.locator('.composer textarea')
  const notice = page.locator('.composer .branch')
  const send = async (text) => {
    await input.fill(text)
    await input.press('Enter')
  }
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.evaluate(async () => {
    const tauri = window.__TAURI_INTERNALS__
    window.finished = []
    await tauri.invoke('plugin:event|listen', {
      event: 'cli-event',
      target: { kind: 'Any' },
      handler: tauri.transformCallback(({ payload: { message } }) => {
        if (message.type === 'result') window.finished.push(message.session_id)
      }),
    })
  })
  const waitForResult = (n) =>
    page.waitForFunction((count) => window.finished.length === count, n, { timeout: 25000 })
  const first = 'Hello local test one'
  const second = 'Testing a different branch'
  await send(first)
  await waitForResult(1)
  await input.fill('/fork')
  await page.locator('.hint.selected').filter({ hasText: '/fork' }).waitFor()
  await input.press('Enter')
  await notice.waitFor()
  await page.waitForFunction(() => document.querySelector('.composer textarea').value === '')
  await input.fill('Keep this draft')
  await screenshot('fork-pending')
  await notice.locator('button').click()
  await notice.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), 'Keep this draft')
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await send('/branch')
  await notice.waitFor()
  await page.waitForFunction(() => document.querySelector('.composer textarea').value === '')
  assert.equal(await page.evaluate(() => window.finished.length), 1)
  await send(second)
  await waitForResult(2)
  await notice.waitFor({ state: 'detached' })
  const [parent, fork] = await page.evaluate(() => window.finished)
  assert.ok(parent && fork && parent !== fork)
  const root = join(dirname(cwd), '.claude', 'projects')
  const history = (id) => {
    const file = readdirSync(root, { recursive: true }).find((file) => file.endsWith(id + '.jsonl'))
    assert.ok(file)
    return readFileSync(join(root, file), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((event) => event.type === 'user')
      .map((event) => JSON.stringify(event.message.content))
  }
  const source = history(parent)
  const branch = history(fork)
  assert.ok(source.some((s) => s.includes(first)))
  assert.ok(!source.some((s) => s.includes(second)))
  assert.ok(branch.some((s) => s.includes(first)))
  assert.ok(branch.some((s) => s.includes(second)))
  assert.ok(![...source, ...branch].some((s) => s.includes('/fork') || s.includes('/branch')))
  console.log('Fork hint, cancellation, draft preservation, distinct session and branch history passed')
})
