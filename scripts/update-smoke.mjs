// Windows: node scripts/update-smoke.mjs [path-to-ccg.exe] [--english]
// The only updater allowed by this test is the disposable executable below.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'

if (process.platform !== 'win32') throw Error('This test requires Windows PowerShell and WebView2.')
const app = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../src-tauri/target/release/ccg.exe', import.meta.url))
const temp = await realpath(tmpdir())
const root = await mkdtemp(join(temp, 'ccg-update-test-'))
const profile = join(root, 'webview')
const bin = join(root, '.local', 'bin')
const mock = join(bin, 'claude.exe')
const state = join(bin, 'version.txt')
const calls = join(bin, 'updates.txt')
const fail = join(bin, 'fail-next')
const initial = '9.7.99' // Deliberately changes the number of digits after updating.
const latest = '9.8.2'
// Never inherit a user's PATH, installation, credentials or Claude settings.
const env = {
  SystemRoot: process.env.SystemRoot,
  windir: process.env.SystemRoot,
  SystemDrive: process.env.SystemDrive,
  PATH: bin,
  HOME: root,
  USERPROFILE: root,
  APPDATA: join(root, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(root, 'AppData', 'Local'),
  TEMP: root,
  TMP: root,
  CLAUDE_CONFIG_DIR: join(root, '.claude'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CCG_TEST_DISABLE_NOTIFICATIONS: '1',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  WEBVIEW2_USER_DATA_FOLDER: profile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
}

async function makeMock() {
  for (const path of [bin, profile, env.APPDATA, env.LOCALAPPDATA, env.CLAUDE_CONFIG_DIR, '.qa'])
    await mkdir(path, { recursive: true })
  await writeFile(state, initial)
  await writeFile(calls, '')
  const compiler = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const source = [
    "$ErrorActionPreference = 'Stop'",
    "$out = Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'",
    "Add-Type -Language CSharp -ReferencedAssemblies System.dll,System.Web.Extensions.dll -OutputAssembly $out -OutputType ConsoleApplication -TypeDefinition @'",
    'using System;',
    'using System.IO;',
    'using System.Threading;',
    'public class TestCLI {',
    '  public static int Main(string[] args) {',
    '    Directory.SetCurrentDirectory(AppDomain.CurrentDomain.BaseDirectory);',
    '    string version = File.ReadAllText("version.txt").Trim();',
    '    if (Array.IndexOf(args, "--safe-mode") >= 0) {',
    '      var json = new System.Web.Script.Serialization.JavaScriptSerializer();',
    '      string line;',
    '      while ((line = Console.ReadLine()) != null) {',
    '        var input = json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(line);',
    '        if ((string)input["type"] != "control_request") return 2;',
    '        var receipt = new { subtype = "success", request_id = input["request_id"],',
    '          response = new { claude_code_version = version, applied = new { model = "mock" } } };',
    '        Console.WriteLine(json.Serialize(new { type = "control_response", response = receipt }));',
    '      }',
    '      return 0;',
    '    }',
    '    if (args.Length != 1) return 2;',
    '    if (args[0] == "--version") { Console.WriteLine(version); return 0; }',
    '    if (args[0] != "update") return 2;',
    '    File.AppendAllText("updates.txt", "update\\n");',
    '    Console.WriteLine("Downloading Claude Code 37%");',
    '    Thread.Sleep(2200);',
    '    if (File.Exists("fail-next")) { Console.Error.WriteLine("Mock update failed."); return 1; }',
    '    if (version == "9.8.2") Console.WriteLine("Claude Code is already up to date.");',
    '    else { File.WriteAllText("version.txt", "9.8.2"); Console.WriteLine("Updated to 9.8.2"); }',
    '    return 0;',
    '  }',
    '}',
    "'@",
  ].join('\n')
  await promisify(execFile)(
    compiler,
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(source, 'utf16le').toString('base64'),
    ],
    { cwd: root, env, windowsHide: true, timeout: 30000 },
  )
  assert.equal(await realpath(mock), mock)
  const bytes = await readFile(mock)
  assert.equal(bytes.toString('ascii', 0, 2), 'MZ')
  return bytes
}

async function waitFor(check, message) {
  const deadline = Date.now() + 20000
  do {
    const result = await check()
    if (result) return result
    await sleep(75)
  } while (Date.now() < deadline)
  throw Error(message)
}

async function checkSettings(page, compiled) {
  const settings = page.locator('.settings')
  const version = settings.locator('.kernel-version')
  const button = settings.locator('.kernel-update')
  const check = settings.locator('.kernel-check')
  const status = button.locator('.kernel-status')
  const capture = (name) =>
    page.screenshot({
      scale: 'device',
      path: '.qa/' + name + (process.argv.includes('--english') ? '-en' : '') + '.png',
    })
  let baseline
  async function checkLayout(phase) {
    const { bounds, overflow } = await settings.evaluate(async (root) => {
      await document.fonts.ready
      // Wait for page entrance, never for the infinite spinner inside the button.
      const panel = root.querySelector('.settings-scroll > section')
      await Promise.all(
        [...root.getAnimations(), ...panel.getAnimations()].map((animation) => animation.finished),
      )
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      // On smaller windows the controls can scroll into view. Measure relative
      // to the settings content so scrolling cannot mask a row changing height.
      const top = panel.getBoundingClientRect().top
      const rect = (node) => {
        const { x, y, width, height } = node.getBoundingClientRect()
        // Subtracting two viewport coordinates after scrolling at fractional
        // display scaling can introduce ~0.00002 CSS px of rounding noise.
        return { x, y: Number((y - top).toFixed(3)), width, height }
      }
      const parts = [
        '.kernel',
        '.kernel-name',
        '.kernel-version',
        '.kernel-check',
        '.kernel-update',
        '.kernel-status',
      ]
      const bounds = { section: rect(panel) }
      const overflow = []
      for (const selector of parts) {
        const node = panel.querySelector(selector)
        bounds[selector] = rect(node)
        // In the stacked layout the version is as wide as its digits. Its
        // origin, height and the containing column must stay fixed.
        if (
          selector === '.kernel-version' &&
          getComputedStyle(node.parentElement).flexDirection === 'column'
        )
          delete bounds[selector].width
        if (
          !node.clientHeight ||
          !node.clientWidth ||
          node.scrollWidth > node.clientWidth ||
          node.scrollHeight > node.clientHeight
        )
          overflow.push(selector)
      }
      const body = root.querySelector('.settings-scroll')
      if (body.scrollWidth > body.clientWidth) overflow.push('settings')
      return { bounds, overflow }
    })
    assert.deepEqual(overflow, [], 'Clipped update text during ' + phase)
    const row = bounds['.kernel']
    const action = bounds['.kernel-update']
    assert.ok(Math.abs(row.y + row.height / 2 - action.y - action.height / 2) <= 1, 'Single update row')
    assert.equal(await settings.locator('.kernel:last-child').count(), 1, 'No extra status row')
    baseline ??= bounds
    assert.deepEqual(bounds, baseline, 'Settings layout changed during ' + phase)
  }
  async function open() {
    await page.keyboard.press('Control+,')
    await settings.locator('[data-page="general"][aria-current="page"]').waitFor()
    await button.waitFor()
    await button.scrollIntoViewIfNeeded()
  }
  async function verify(expected, count) {
    assert.equal(await realpath(mock), mock)
    assert.ok((await readFile(mock)).equals(compiled), 'The mock executable changed')
    assert.equal(await readFile(state, 'utf8'), expected)
    assert.equal(await readFile(calls, 'utf8'), 'update\n'.repeat(count))
    await version.filter({ hasText: expected }).waitFor()
    assert.equal(
      await version.getAttribute('title'),
      mock,
      'Refusing to update a different installation',
    )
    assert.equal((await version.innerText()).trim(), expected)
  }
  async function update(expected, count) {
    await settings.locator('.kernel-update:enabled').waitFor()
    await verify(expected, count)
    // Recheck the exact executable and version at the instant of dispatch.
    // Do not let Playwright retry a click against a different settings panel.
    await button.evaluate(
      (target, { path, expected }) => {
        const value = target.closest('.settings .kernel')?.querySelector('.kernel-version')
        if (
          !target.isConnected ||
          target.disabled ||
          value?.title !== path ||
          value.innerText.trim() !== expected
        )
          throw Error('Refusing update outside the isolated test installation')
        target.click()
      },
      { path: mock, expected },
    )
    await settings.locator('.kernel-update:disabled').waitFor()
  }
  async function finished(message, count) {
    await status.filter({ hasText: message }).waitFor()
    await verify(latest, count)
  }

  await page.locator('header .history-button').waitFor()
  assert.equal(await page.locator('.composer').count(), 0, 'Expected global history only')
  // Stub just the version lookup. Local version discovery and updates still use
  // the real Rust bridge and the disposable CLI above.
  await page.evaluate((latest) => {
    const original = window.fetch
    const endpoint = window.__TAURI_INTERNALS__.convertFileSrc('check_cli_update', 'ipc')
    window.lookups = []
    window.available = latest
    window.fetch = async (url, init) => {
      if (String(url) !== endpoint) return original(url, init)
      window.lookups.push(JSON.parse(init.body))
      // Hold the manual lookup while WebView renders its busy state, including
      // on background desktops where frame timing can exceed the mock latency.
      if (window.lookups.length === 2)
        await new Promise((resolve) => {
          window.finishLookup = resolve
        })
      else await new Promise((resolve) => setTimeout(resolve, 300))
      return new Response(JSON.stringify(window.available), {
        headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'ok' },
      })
    }
  }, latest)
  if (process.argv.includes('--english')) await page.setViewportSize({ width: 520, height: 800 })
  await open()
  await settings
    .getByText(process.argv.includes('--english') ? 'English' : '简体中文', { exact: true })
    .click()
  await verify(initial, 0)
  await status.filter({ hasText: latest }).waitFor()
  await checkLayout('idle')
  await capture('kernel-before')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  await open()
  await settings.locator('.kernel-check:enabled').waitFor()
  assert.equal(await page.evaluate(() => window.lookups.length), 1)
  await status.filter({ hasText: latest }).waitFor()
  await check.click()
  await check.locator('.spin').waitFor()
  await checkLayout('checking')
  await page.evaluate(() => window.finishLookup())
  await settings.locator('.kernel-check:enabled').waitFor()
  assert.deepEqual(await page.evaluate(() => window.lookups), [
    { channel: 'latest' },
    { channel: 'latest' },
  ])
  await verify(initial, 0)
  const width = await button.evaluate((el) => el.offsetWidth)
  await update(initial, 0)
  await checkLayout('updating')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  await open()
  assert.ok(await button.isDisabled(), 'Reopening settings should preserve the in-flight update')
  const meter = button.getByRole('progressbar')
  await meter.filter({ hasText: '37%' }).waitFor()
  assert.equal(await meter.getAttribute('aria-valuenow'), '37')
  assert.equal(await button.evaluate((el) => el.offsetWidth), width)
  await checkLayout('reopened during update')
  await capture('kernel-updating')
  await finished(/已更新|Updated/i, 1)
  assert.ok(await button.isDisabled())
  await checkLayout('updated')
  await capture('kernel-update')
  await button.hover()
  await settings
    .locator('#kernel-detail')
    .filter({ hasText: /新会话|New sessions/ })
    .waitFor()
  await checkLayout('with hint')
  await page.mouse.move(1, 1)
  await status.filter({ hasText: /已是最新|Up to date/ }).waitFor()
  await checkLayout('ready again')
  assert.ok(await button.isDisabled())
  await check.click()
  await settings.locator('.kernel-check:enabled').waitFor()
  assert.ok(await button.isDisabled())
  await verify(latest, 1)
  await checkLayout('up to date')
  await capture('kernel-current')
  await page.evaluate(() => {
    window.available = '9.8.3'
  })
  await check.click()
  await status.filter({ hasText: '9.8.3' }).waitFor()
  await writeFile(fail, '1')
  await update(latest, 1)
  await finished(/重试|Retry/i, 2)
  await checkLayout('failure')
  await capture('kernel-failure')
  await button.hover()
  await settings
    .locator('#kernel-detail')
    .filter({ hasText: /失败|failed|重试|try again/i })
    .waitFor()
  await checkLayout('retry hint')
  await capture('kernel-detail')
  await page.mouse.move(1, 1)
  await unlink(fail)
  await update(latest, 2)
  await finished(/已是最新|Up to date/i, 3)
  assert.ok(await button.isDisabled())
  await checkLayout('retry')
}

let child, browser, page
try {
  const compiled = await makeMock()
  child = spawn(app, ['--global'], { cwd: root, env, windowsHide: true, stdio: 'ignore' })
  await once(child, 'spawn')
  browser = await waitFor(async () => {
    assert.equal(child.exitCode, null, 'The isolated app exited or forwarded to another instance')
    const file = join(profile, 'EBWebView', 'DevToolsActivePort')
    const [port, route] = (await readFile(file, 'utf8').catch(() => '')).trim().split(/\r?\n/)
    if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[\da-f-]+$/i.test(route || '')) return
    return chromium.connectOverCDP('ws://127.0.0.1:' + port + route, { timeout: 2500 }).catch(() => null)
  }, 'No isolated WebView2 instance')
  page = await waitFor(
    () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url())),
    'No CCG page',
  )
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await checkSettings(page, compiled)
  assert.deepEqual(errors, [])
  console.log('Mock update, version refresh, repeated checks, failure and retry passed.')
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: '.qa/kernel-failed.png' }).catch(() => {})
  throw error
} finally {
  try {
    if (page && !page.isClosed()) {
      await page
        .evaluate(() => {
          void window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: 'main' })
        })
        .catch(() => {})
      await waitFor(() => child.exitCode !== null, 'The isolated app did not exit')
      assert.equal(child.exitCode, 0)
    }
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
    await browser?.close().catch(() => {})
    assert.equal(dirname(root), temp)
    assert.ok(basename(root).startsWith('ccg-update-test-'))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
  }
}
