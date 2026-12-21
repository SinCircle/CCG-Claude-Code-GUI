// Windows: node scripts/startup-smoke.mjs [path-to-ccg.exe]
// The desktop harness supplies an isolated Claude profile and a loopback model.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, cwd, profile, env }) => {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const input = page.locator('.composer textarea')
  const model = page.locator('.composer .bar .model')
  const dialog = page.locator('dialog[open]')
  const project = page.locator('.composer .shelf .project')
  const timeout = 25000
  async function ready(folder) {
    await page.locator('.composer .model[aria-busy="false"]').waitFor({ timeout: 25000 })
    await model
      .locator('.effort')
      .filter({ hasText: /High|高/ })
      .waitFor({ timeout })
    assert.match(await model.innerText(), /Sonnet 5\.5/)
    assert.equal(await project.getAttribute('title'), folder)
    assert.equal(await input.inputValue(), '')
    assert.equal(await dialog.count(), 0)
  }

  // No click, key press, model picker or synthetic focus before the CLI is ready.
  await ready(cwd)

  // Observe the real handshake on the next project. The first one can finish
  // before WebView2 accepts the debugging connection. Retain only generation IDs.
  await page.evaluate(async () => {
    const tauri = window.__TAURI_INTERNALS__
    const trace = (window.startupTrace = { init: [], settings: [], results: [] })
    await tauri.invoke('plugin:event|listen', {
      event: 'cli-event',
      target: { kind: 'Any' },
      handler: tauri.transformCallback(({ payload: { generation, message } }) => {
        if (message.type === 'control_response' && message.response?.subtype === 'success') {
          if (message.response.request_id === 'ccg-init') trace.init.push(generation)
          if (message.response.response?.applied?.model) trace.settings.push(generation)
        }
        if (message.type === 'result') trace.results.push(generation)
      }),
    })
  })
  const trace = () => page.evaluate(() => window.startupTrace)
  const other = mkdtempSync(join(dirname(cwd), 'new project '))
  const exe = resolve(process.argv[2] || 'src-tauri/target/release/ccg.exe')
  await promisify(execFile)(exe, ['--cwd', other], {
    cwd: other,
    env: {
      SystemRoot: env.SystemRoot,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      USERPROFILE: dirname(cwd),
      CLAUDE_CONFIG_DIR: join(dirname(cwd), '.claude'),
      CCG_TEST_DISABLE_NOTIFICATIONS: '1',
    },
    windowsHide: true,
    timeout: 10000,
  })

  // Only a new directory needs consent. Request it on entry and respect Cancel.
  const prompt = dialog.locator('.callout').filter({ hasText: other })
  await prompt.waitFor()
  await dialog.locator('.end .soft').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await project.getAttribute('title'), other)
  assert.equal(await input.inputValue(), '')
  assert.deepEqual((await trace()).init, [])

  await page.keyboard.press('Control+n')
  await prompt.waitFor()
  await dialog.locator('.end .primary').click()
  await ready(other)
  await page.waitForFunction(
    () => window.startupTrace.settings.includes(window.startupTrace.init[0]),
    null,
    { timeout },
  )
  const before = await trace()
  assert.equal(before.init.length, 1)
  const [generation] = before.init
  assert.deepEqual(before.results, [], 'Starting the CLI must not submit a prompt')

  await input.fill('CCG_STARTUP_TEST')
  await input.press('Enter')
  await page
    .locator('.thread')
    .getByText(/Local test passed/)
    .first()
    .waitFor({ timeout })
  await page.waitForFunction(() => window.startupTrace.results.length > 0, null, { timeout })
  await project.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.composer .shelf').count(), 0)
  const more = page.locator('.composer [data-menu="more"]')
  const folder = page.locator('.floating .project-entry')
  await more.click()
  assert.equal(await folder.getAttribute('title'), other)
  await folder.click()
  await page.locator('.floating .project-entry[aria-expanded="true"]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.floating .project-entry[aria-expanded="false"]:focus').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.composer [data-menu="more"]:focus').waitFor()
  const after = await trace()
  assert.deepEqual(after.init, [generation], 'First send started a second CLI')
  assert.deepEqual(after.results, [generation], 'First send did not reuse the prepared CLI')
  console.log('Startup settings, project trust, cancellation and first-send reuse passed.')
})
