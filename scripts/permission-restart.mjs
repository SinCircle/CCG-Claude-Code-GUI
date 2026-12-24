// Windows: node scripts/permission-restart.mjs release/ccg.exe
// One isolated WebView profile across launches and projects. No real CLI, account or model.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { existingProfile } from './desktop-smoke.mjs'

if (process.platform !== 'win32') throw Error('Requires Windows PowerShell and WebView2.')
const exe = resolve(process.argv[2] || 'src-tauri/target/release/ccg.exe')
const execute = promisify(execFile)
const temp = await realpath(tmpdir())
const root = await mkdtemp(join(temp, 'ccg-permission-'))
const project = join(root, 'trusted project')
const other = join(root, 'second trusted project')
const profile = join(root, 'webview')
const config = join(root, '.claude')
const bin = join(root, '.local', 'bin')
const sessionId = randomUUID()
const model = 'fixture-model'
const env = {
  SystemRoot: process.env.SystemRoot,
  windir: process.env.SystemRoot,
  SystemDrive: process.env.SystemDrive,
  PATH: bin,
  USERPROFILE: root,
  HOME: root,
  APPDATA: join(root, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(root, 'AppData', 'Local'),
  TEMP: root,
  TMP: root,
  CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  CCG_TEST_DISABLE_NOTIFICATIONS: '1',
  WEBVIEW2_USER_DATA_FOLDER: profile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
}
const failures = []
const seen = new Set()
let previousRoute

async function prepare() {
  const dir = join(config, 'projects', 'fixture')
  for (const path of [project, other, bin, profile, dir, env.APPDATA, env.LOCALAPPDATA])
    await mkdir(path, { recursive: true })
  await writeFile(
    join(config, '.claude.json'),
    JSON.stringify({
      projects: {
        [project]: { hasTrustDialogAccepted: true },
        [other]: { hasTrustDialogAccepted: true },
      },
    }),
  )
  const row = {
    type: 'user',
    uuid: randomUUID(),
    parentUuid: null,
    cwd: project,
    sessionId,
    timestamp: new Date(Date.now() - 3600000).toISOString(),
    message: { role: 'user', content: 'Permission fixture' },
  }
  await writeFile(join(dir, sessionId + '.jsonl'), JSON.stringify(row) + '\n')

  // Gate each CLI's handshake and settings separately. Even a slow WebView2 debug
  // attachment sees the untouched toolbar before the first CLI reply.
  const compiler = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const source = String.raw`
$ErrorActionPreference = 'Stop'
$out = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
Add-Type -ReferencedAssemblies System.dll,System.Web.Extensions.dll -OutputAssembly $out -OutputType ConsoleApplication -TypeDefinition @"
using System;
using System.IO;
using System.Threading;
using System.Collections.Generic;
using System.Web.Script.Serialization;
public class PermissionCLI {
  static void Wait(string path) {
    for (int i = 0; i < 2200; i++) {
      if (File.Exists(path)) return;
      Thread.Sleep(10);
    }
    Environment.Exit(1);
  }
  public static void Main(string[] args) {
    const string version = "9.9.123";
    if (Array.IndexOf(args, "--version") >= 0) { Console.WriteLine(version); return; }
    if (Array.IndexOf(args, "auth") >= 0) return;
    var path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Guid.NewGuid() + ".trace");
    int flag = Array.IndexOf(args, "--permission-mode");
    var mode = flag < 0 ? Environment.GetEnvironmentVariable("CCG_MOCK_MODE") : args[flag + 1];
    var json = new JavaScriptSerializer();
    File.WriteAllText(path, json.Serialize(new { args, cwd = Directory.GetCurrentDirectory() }) + "\n");
    string line;
    while ((line = Console.ReadLine()) != null) {
      File.AppendAllText(path, line + "\n");
      var input = json.Deserialize<Dictionary<string, object>>(line);
      if ((string)input["type"] != "control_request") continue;
      var request = (Dictionary<string, object>)input["request"];
      var action = (string)request["subtype"];
      object response = new object();
      if (action == "initialize") {
        Wait(path + ".initialize");
        var models = new[] { new { value = "default", resolvedModel = "catalog-default" } };
        response = new { current_permission_mode = mode, claude_code_version = version, models };
      } else if (action == "get_settings") {
        Wait(path + ".get_settings");
        response = new { applied = new { model = "${model}", effort = "high" } };
      } else if (action == "set_permission_mode") {
        mode = (string)request["mode"];
        response = new { mode };
      }
      var receipt = new { subtype = "success", request_id = input["request_id"], response };
      Console.WriteLine(json.Serialize(new { type = "control_response", response = receipt }));
      if (action == "get_settings") File.WriteAllText(path + ".ready", "1");
    }
  }
}
"@
`
  await execute(
    compiler,
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(source, 'utf16le').toString('base64'),
    ],
    { env, cwd: root, windowsHide: true, timeout: 30000 },
  )
  assert.equal(await realpath(join(bin, 'claude.exe')), join(bin, 'claude.exe'))
}

async function waitFor(read, reason) {
  const deadline = Date.now() + 15000
  do {
    const value = await read()
    if (value) return value
    await sleep(35)
  } while (Date.now() < deadline)
  throw Error(reason)
}

const traces = async () => (await readdir(bin)).filter((name) => name.endsWith('.trace'))
async function record(name) {
  const text = await readFile(join(bin, name), 'utf8').catch(() => '')
  const [meta, ...messages] = text
    .split('\n')
    .slice(0, -1)
    .map((line) => JSON.parse(line))
  assert.ok(
    messages.every((m) => m.type === 'control_request'),
    'Unexpected user prompt',
  )
  return { ...meta, requests: messages.map((m) => m.request) }
}

// Keep every painted state and its frame count, skipping identical frames in the log.
async function startSampling(page) {
  await page.evaluate(() => {
    const samples = (window.toolbarFrames = [])
    function sample() {
      const bar = document.querySelector('.composer .bar')
      if (bar && bar.getClientRects().length && !bar.closest('.invisible')) {
        const value = (selector) => bar.querySelector(selector)?.textContent.trim() || ''
        const mode = value('.mode .ellipsis')
        const model = value('.model .ellipsis')
        const effort = value('.model .effort')
        const previous = samples.at(-1)
        if (previous && previous.mode === mode && previous.model === model && previous.effort === effort)
          previous.count++
        else samples.push({ mode, model, effort, count: 1 })
      }
      window.sampling = requestAnimationFrame(sample)
    }
    window.sampling = requestAnimationFrame(sample)
  })
}
const rendered = (page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
  })

async function finishSampling(page, label, cold = false, bypass = false) {
  await rendered(page)
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.sampling)
    return window.toolbarFrames
  })
  assert.ok(frames.length, 'No paint sampled')
  const expected = cold ? frames.slice(-1) : frames
  const mode = bypass ? /^(Bypass permissions|绕过权限)$/ : /^(Auto|自动判断)$/
  if ((bypass ? frames : expected).some((f) => !mode.test(f.mode))) failures.push(label + ': permission')
  if (expected.some((f) => f.model !== model || !/^(High|高)$/.test(f.effort)))
    failures.push(label + ': model/effort')
  return frames
}

async function check(page, label, explicit, action, resume = false, cold = false, folder = project) {
  await startSampling(page)
  if (action) await action()
  const name = await waitFor(async () => (await traces()).find((n) => !seen.has(n)), label + ': no CLI')
  seen.add(name)
  const path = join(bin, name)
  for (const stage of ['initialize', 'get_settings']) {
    await waitFor(
      async () => (await record(name)).requests.some((r) => r.subtype === stage),
      label + ': ' + stage,
    )
    await page.locator('.composer .bar .mode').waitFor()
    await rendered(page)
    await writeFile(path + '.' + stage, '1')
  }
  await waitFor(() => readFile(path + '.ready', 'utf8').catch(() => ''), label + ': no settings reply')
  const frames = await finishSampling(page, label, cold, explicit === 'bypassPermissions')
  const { args, cwd, requests } = await record(name)
  assert.equal(cwd, folder)
  assert.ok(!requests.some((r) => r.subtype === 'set_permission_mode'), 'Unexpected mode change')
  const flag = (key) => (args.includes(key) ? args[args.indexOf(key) + 1] : null)
  console.log(label, { permission: flag('--permission-mode'), resume: flag('--resume'), frames })
  assert.equal(flag('--resume'), resume ? sessionId : null)
  assert.equal(flag('--permission-mode'), explicit === true ? 'auto' : explicit || null)
  assert.equal(flag('--model'), action && !resume ? model : null)
  assert.equal(flag('--effort'), null)
  return name
}

async function reopen(page) {
  const label = 'Selected Auto · reopen same folder'
  await page.evaluate(async () => {
    const tauri = window.__TAURI_INTERNALS__
    await tauri.invoke('plugin:event|listen', {
      event: 'ccg-launch',
      target: { kind: 'Any' },
      handler: tauri.transformCallback(() => {
        window.reopened = true
      }),
    })
  })
  await startSampling(page)
  await execute(exe, ['--cwd', project], { cwd: project, env, windowsHide: true, timeout: 10000 })
  await page.waitForFunction(() => window.reopened)
  console.log(label, { frames: await finishSampling(page, label) })
  assert.equal((await traces()).length, seen.size, 'Reopening the active folder started another CLI')
}

async function launch(mode, run, folder = project) {
  const child = spawn(exe, ['--cwd', folder], {
    env: { ...env, CCG_MOCK_MODE: mode },
    cwd: folder,
    windowsHide: true,
    stdio: 'ignore',
  })
  await once(child, 'spawn')
  let browser
  try {
    browser = await waitFor(async () => {
      assert.equal(child.exitCode, null, 'Test process exited too early')
      const data = await readFile(join(profile, 'EBWebView', 'DevToolsActivePort'), 'utf8').catch(
        () => '',
      )
      const [port, route] = data.trim().split(/\r?\n/)
      if (
        route === previousRoute ||
        !/^\d+$/.test(port) ||
        !/^\/devtools\/browser\/[\da-f-]+$/i.test(route || '')
      )
        return
      const ws = 'ws://127.0.0.1:' + port + route
      const connection = await chromium.connectOverCDP(ws, { timeout: 1500 }).catch(() => null)
      if (connection) previousRoute = route
      return connection
    }, 'No new WebView2 process')
    const page = await waitFor(
      () =>
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url())),
      'No CCG page',
    )
    page.setDefaultTimeout(10000)
    await existingProfile(page, project)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await run(page)
    assert.deepEqual(errors, [])
    assert.equal((await traces()).length, seen.size)
    await page
      .evaluate(() => {
        void window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: 'main' })
      })
      .catch((error) => {
        if (!page.isClosed()) throw error
      })
    await waitFor(() => child.exitCode !== null, 'CCG did not exit')
    assert.equal(child.exitCode, 0)
    await waitFor(() => !browser.isConnected(), 'WebView2 not closed')
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
    await browser?.close().catch(() => {})
  }
}

async function history(page) {
  const button = page.locator('header .history-button')
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  await page.locator('.history .session .main').filter({ hasText: 'Permission fixture' }).click()
}

try {
  await prepare()
  await launch('auto', async (page) => {
    await check(page, 'First connection', false, null, false, true)
    await check(page, 'CLI Auto · new', true, () => page.keyboard.press('Control+n'))
    await check(page, 'CLI Auto · history', false, () => history(page), true)
  })
  await launch('auto', async (page) => {
    const source = await check(page, 'CLI Auto · restart', false)
    // Select a different mode first so Auto is an actual user change.
    const mode = page.locator('.composer .bar .mode')
    const options = page.locator('.composer .floating button.option')
    for (const label of [/接受编辑|Accept edits/, /自动判断|Auto/]) {
      await mode.click()
      await options.filter({ hasText: label }).click()
      await mode.locator('.ellipsis').filter({ hasText: label }).waitFor()
    }
    const changes = (await record(source)).requests.filter((r) => r.subtype === 'set_permission_mode')
    assert.deepEqual(
      changes.map((r) => r.mode),
      ['acceptEdits', 'auto'],
    )
    await reopen(page)
    await check(page, 'Selected Auto · new', true, () => page.keyboard.press('Control+n'))
    await check(page, 'Selected Auto · history', true, () => history(page), true)
  })
  // A changed CLI default proves that --permission-mode, not the mock, restores the choice.
  await launch('default', async (page) => {
    await check(page, 'Selected Auto · restart', true)
    const mode = page.locator('.composer .bar .mode')
    await mode.click()
    await page
      .locator('.floating .option')
      .filter({ hasText: /绕过权限|Bypass permissions/ })
      .click()
    await page.locator('dialog[open] .danger').click()
    await mode
      .locator('.ellipsis')
      .filter({ hasText: /绕过权限|Bypass permissions/ })
      .waitFor()
    await check(page, 'Selected Bypass · new', 'bypassPermissions', () =>
      page.keyboard.press('Control+n'),
    )
  })
  await launch(
    'auto',
    async (page) => {
      await check(page, 'Selected Bypass · other project', 'bypassPermissions', null, false, true, other)
      const mode = page.locator('.composer .bar .mode')
      await mode.click()
      await page
        .locator('.floating .option')
        .filter({ hasText: /自动判断|Auto/ })
        .click()
      await mode
        .locator('.ellipsis')
        .filter({ hasText: /自动判断|Auto/ })
        .waitFor()
    },
    other,
  )
  await launch('default', (page) => check(page, 'Selected Auto · original project', true))
  assert.deepEqual(failures, [], 'Toolbar regressions, see frame logs above')
  console.log('PASS: Auto and Bypass across new chats, trusted projects, history and process restarts.')
} finally {
  assert.equal(dirname(root), temp)
  assert.ok(basename(root).startsWith('ccg-permission-'))
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
}
