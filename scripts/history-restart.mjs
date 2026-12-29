// Windows: node scripts/history-restart.mjs [path-to-release-ccg.exe]
// Reuse only this test's profile across full application and WebView2 launches.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { existingProfile } from './desktop-smoke.mjs'

if (process.platform !== 'win32') throw Error('This test requires Windows and WebView2.')
const exe = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../src-tauri/target/release/ccg.exe', import.meta.url))
const temp = resolve(tmpdir())
const root = await mkdtemp(join(temp, 'ccg-history-restart-'))
const profile = join(root, 'webview')
const config = join(root, '.claude')
// launch::scope_profile isolates the Windows single-instance mutex by this same
// WEBVIEW2_USER_DATA_FOLDER. Do not inherit any Claude keys, providers or hooks.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|SystemDrive|windir|COMSPEC|ProgramFiles(\(x86\))?|ProgramData|OS|PROCESSOR_ARCHITECTURE|PATHEXT|USERDOMAIN|USERNAME)$/i.test(
      key,
    ),
  ),
)
Object.assign(env, {
  PATH: join(process.env.SystemRoot, 'System32') + ';' + process.env.SystemRoot,
  HOME: root,
  USERPROFILE: root,
  APPDATA: join(root, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(root, 'AppData', 'Local'),
  TEMP: root,
  TMP: root,
  CLAUDE_CONFIG_DIR: config,
  CCG_TEST_DISABLE_NOTIFICATIONS: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  WEBVIEW2_USER_DATA_FOLDER: profile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
})

const projects = ['alpha-notes', 'beta-notes']
const [alpha, beta] = projects
const title = (name) => 'Review ' + name
const recent = [title(alpha), ...Array.from({ length: 7 }, (_, i) => 'Recent note ' + (i + 1))]
const older = ['Archived note A', 'Archived note B', 'Archived note C']
async function seed() {
  const now = Date.now()
  for (const path of [env.APPDATA, env.LOCALAPPDATA, profile]) await mkdir(path, { recursive: true })
  for (const name of projects) {
    const cwd = join(root, name)
    const dir = join(config, 'projects', name)
    await mkdir(cwd)
    await mkdir(dir, { recursive: true })
    const titles = name === alpha ? [...recent, ...older] : [title(name)]
    for (const [i, content] of titles.entries()) {
      const hours = i < recent.length ? i : 96 + (i - recent.length) * 24
      const date = new Date(now - hours * 3600000)
      const sessionId = randomUUID()
      const entry = {
        type: 'user',
        uuid: randomUUID(),
        parentUuid: null,
        sessionId,
        cwd,
        timestamp: date.toISOString(),
        message: { role: 'user', content },
      }
      const file = join(dir, sessionId + '.jsonl')
      // All files are written now. Their message timestamps must still
      // control ordering and the three-day cutoff after restarting.
      await writeFile(file, JSON.stringify(entry) + '\n')
    }
  }
}

async function checkCombinedHistory(history) {
  const more = history.locator('.more[data-older^="old/"]')
  const shown = recent.slice(0, 6)
  const hidden = [...recent.slice(6), ...older]
  async function checkRows(expanded) {
    assert.equal(await history.locator('.more').count(), 1, 'Expected one combined history control')
    assert.equal(await more.getAttribute('aria-expanded'), String(expanded))
    const labels = await history.locator('.session .main .ellipsis').allInnerTexts()
    assert.deepEqual(
      labels.filter((label) => label !== title(beta)),
      expanded ? [...shown, ...hidden] : shown,
    )
    assert.equal(await more.locator('svg, span').count(), 0)
    assert.match(await more.innerText(), expanded ? /^(收起|Show less)$/ : /^(显示更多|Show more)$/)
  }
  await checkRows(false)
  await more.click()
  await checkRows(true)
  await more.click()
  await history.getByText(hidden[0], { exact: true }).waitFor({ state: 'detached' })
  await checkRows(false)
}

async function waitFor(get, message, timeout = 15000) {
  const deadline = Date.now() + timeout
  do {
    const value = await get()
    if (value) return value
    await sleep(80)
  } while (Date.now() < deadline)
  throw Error(message)
}

let previousRoute
async function launch(check, hidden = false) {
  const child = spawn(exe, ['--global'], { cwd: root, env, windowsHide: true, stdio: 'ignore' })
  await once(child, 'spawn')
  let browser, page
  const errors = []
  try {
    browser = await waitFor(async () => {
      assert.equal(
        child.exitCode,
        null,
        'The test process exited early or forwarded to another instance',
      )
      const file = join(profile, 'EBWebView', 'DevToolsActivePort')
      const data = await readFile(file, 'utf8').catch(() => '')
      const [port, route] = data.trim().split(/\r?\n/)
      // WebView2 may leave the old port file behind. Never reconnect to the first browser.
      if (
        route === previousRoute ||
        !/^\d+$/.test(port) ||
        !/^\/devtools\/browser\/[\da-f-]+$/i.test(route || '')
      )
        return
      const ws = 'ws://127.0.0.1:' + port + route
      const connection = await chromium.connectOverCDP(ws, { timeout: 2500 }).catch(() => null)
      if (connection) previousRoute = route
      return connection
    }, 'A fresh WebView2 process did not start in the isolated profile')
    page = await waitFor(
      () =>
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url())),
      'The release app page did not appear',
    )
    page.setDefaultTimeout(10000)
    await existingProfile(page)
    page.on('pageerror', (error) => errors.push(error.message))
    const history = page.locator('.history')
    const folder = (name) => history.locator('.project .folder').filter({ hasText: name })
    const mode = (name) => history.locator('[data-mode="' + name + '"]')
    const session = (name) => history.getByText(title(name), { exact: true })
    const toggle = page.locator('header .history-button')
    await toggle.waitFor()
    if (hidden) {
      await page.locator('.landing .recent-item').first().waitFor()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      await toggle.click()
    }
    await history.waitFor()
    await check({ history, toggle, mode, folder, session })
    assert.deepEqual(errors, [])
    // Closing with X can leave the window in the tray. Destroy this isolated
    // window so WebView2 flushes storage before the next complete restart.
    await page
      .evaluate(() => {
        void window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: 'main' })
      })
      .catch((e) => {
        if (!page.isClosed()) throw e
      })
    await waitFor(() => child.exitCode !== null, 'CCG did not exit normally')
    assert.equal(child.exitCode, 0)
    await waitFor(() => !browser.isConnected(), 'The previous WebView2 browser is still connected')
    console.log('Completed isolated --global launch and shutdown, PID', child.pid)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
    await browser?.close().catch(() => {})
  }
}

try {
  await seed()
  await launch(async ({ history, mode, folder, session }) => {
    await folder(alpha).waitFor()
    await folder(beta).waitFor()
    assert.equal(await history.locator('.project .folder').count(), 2)
    assert.equal(await mode('projects').getAttribute('aria-pressed'), 'true')
    assert.equal(await folder(alpha).getAttribute('aria-expanded'), 'true')
    await session(alpha).waitFor()
    await checkCombinedHistory(history)
    await folder(alpha).click()
    await session(alpha).waitFor({ state: 'hidden' })
    assert.equal(await folder(alpha).getAttribute('aria-expanded'), 'false')
    await session(beta).waitFor()
    await mode('recents').click()
    await session(alpha).waitFor()
    const note = history.locator('.session').filter({ hasText: recent[1] })
    await note.hover()
    await note.locator('.pin-chat').click()
    await history.locator('.pinned .main').filter({ hasText: recent[1] }).waitFor()
    assert.equal(await mode('recents').getAttribute('aria-pressed'), 'true')
  })
  await launch(async ({ toggle, history, mode, folder, session }) => {
    await mode('recents').waitFor()
    assert.equal(
      await mode('recents').getAttribute('aria-pressed'),
      'true',
      'Recents mode was not restored',
    )
    await session(alpha).waitFor()
    await session(beta).waitFor()
    await history.locator('.pinned .main').filter({ hasText: recent[1] }).waitFor()
    assert.equal(await history.locator('.session').filter({ hasText: recent[1] }).count(), 1)
    await history.locator('.pinned-heading').click()
    await mode('projects').click()
    await folder(alpha).waitFor()
    assert.equal(await mode('projects').getAttribute('aria-pressed'), 'true')
    assert.equal(
      await folder(alpha).getAttribute('aria-expanded'),
      'false',
      'Collapsed project reopened',
    )
    assert.equal(
      await folder(beta).getAttribute('aria-expanded'),
      'true',
      'Other project also collapsed',
    )
    await session(alpha).waitFor({ state: 'hidden' })
    await session(beta).waitFor()
    await toggle.click()
    await history.waitFor({ state: 'hidden' })
  })
  await launch(async ({ mode, folder, history }) => {
    await folder(alpha).waitFor()
    const pins = history.locator('.pinned-heading')
    assert.equal(await pins.getAttribute('aria-expanded'), 'false')
    await pins.click()
    await history.locator('.pinned .main').filter({ hasText: recent[1] }).waitFor()
    assert.equal(await mode('projects').getAttribute('aria-pressed'), 'true')
    assert.equal(await folder(alpha).getAttribute('aria-expanded'), 'false')
    const page = history.page()
    await history.locator('.pinned .main').filter({ hasText: recent[1] }).click()
    await page.locator('.composer textarea').fill('draft across restarts')
    await page.keyboard.press('Control+b')
    await page.locator('.side-chat textarea').fill('side draft across restarts')
    await sleep(180)
  }, true)
  await launch(async ({ history }) => {
    const page = history.page()
    const input = page.locator('.composer textarea')
    await input.waitFor()
    assert.equal(await input.inputValue(), 'draft across restarts')
    const side = page.locator('.side-chat textarea')
    if (!(await side.isVisible())) await page.keyboard.press('Control+b')
    assert.equal(await side.inputValue(), 'side draft across restarts')
    assert.equal(
      await page.locator('.thread .prompt').filter({ hasText: 'draft across restarts' }).count(),
      0,
    )
    await side.fill('')
    await input.fill('')
    await sleep(180)
  })
  console.log('PASS: pins, history layout, main and side drafts survived full restarts.')
} finally {
  assert.equal(dirname(root), temp)
  assert.ok(basename(root).startsWith('ccg-history-restart-'))
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
}
