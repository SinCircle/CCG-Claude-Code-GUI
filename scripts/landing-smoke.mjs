// Windows: node scripts/landing-smoke.mjs [path-to-ccg.exe]
// Record stdin in a disposable CLI so even events preceding WebView attachment are covered.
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

if (process.platform !== 'win32') throw Error('This test requires Windows PowerShell and WebView2.')
const app = resolve(process.argv[2] || 'src-tauri/target/release/ccg.exe')
const temp = await realpath(tmpdir())
const root = await mkdtemp(join(temp, 'ccg-landing-'))
const launch = join(root, 'untrusted launch folder')
const project = join(root, 'trusted project')
const profile = join(root, 'webview')
const config = join(root, '.claude')
const bin = join(root, '.local', 'bin')
const mock = join(bin, 'claude.exe')
const version = '9.8.217'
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
  CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  CCG_TEST_DISABLE_NOTIFICATIONS: '1',
  WEBVIEW2_USER_DATA_FOLDER: profile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
}

async function prepare() {
  const folder = join(config, 'projects', 'test')
  for (const path of [bin, launch, project, profile, folder, env.APPDATA, env.LOCALAPPDATA])
    await mkdir(path, { recursive: true })
  await writeFile(
    join(config, '.claude.json'),
    JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }),
  )
  const sessionId = randomUUID()
  const row = {
    type: 'user',
    uuid: randomUUID(),
    parentUuid: null,
    sessionId,
    cwd: project,
    timestamp: new Date().toISOString(),
    message: { role: 'user', content: 'Landing test' },
  }
  await writeFile(join(folder, sessionId + '.jsonl'), JSON.stringify(row) + '\n')

  const compiler = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const source = String.raw`
$ErrorActionPreference = 'Stop'
$out = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
Add-Type -ReferencedAssemblies System.dll,System.Web.Extensions.dll -OutputAssembly $out -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
using System.Diagnostics;
using System.Collections.Generic;
using System.Web.Script.Serialization;
public class LandingCLI {
  public static void Main(string[] args) {
    const string version = "${version}";
    if (Array.IndexOf(args, "--version") >= 0) { Console.WriteLine(version); return; }
    if (Array.IndexOf(args, "auth") >= 0) return;
    var model = Array.IndexOf(args, "--safe-mode") >= 0 ? "landing-model" : "project-model";
    var json = new JavaScriptSerializer();
    var root = AppDomain.CurrentDomain.BaseDirectory;
    var pid = Process.GetCurrentProcess().Id;
    var path = Path.Combine(root, pid + ".jsonl");
    var cwd = Directory.GetCurrentDirectory();
    File.WriteAllText(path, json.Serialize(new { pid, cwd, args }) + "\n");
    string line;
    while ((line = Console.ReadLine()) != null) {
      File.AppendAllText(path, line + "\n");
      var input = json.Deserialize<Dictionary<string, object>>(line);
      if ((string)input["type"] != "control_request") continue;
      var request = (Dictionary<string, object>)input["request"];
      var action = (string)request["subtype"];
      object response = new object();
      if (action == "initialize") response = new { claude_code_version = version };
      if (action == "get_settings")
        response = new { applied = new { model, effort = "high" } };
      var receipt = new { subtype = "success", request_id = input["request_id"], response };
      Console.WriteLine(json.Serialize(new { type = "control_response", response = receipt }));
    }
  }
}
'@
`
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
}

async function waitFor(read, message) {
  const deadline = Date.now() + 20000
  do {
    const value = await read()
    if (value) return value
    await sleep(100)
  } while (Date.now() < deadline)
  throw Error(message)
}

async function traces() {
  const files = (await readdir(bin)).filter((file) => file.endsWith('.jsonl'))
  const records = []
  for (const file of files) {
    const text = await readFile(join(bin, file), 'utf8')
    const [meta, ...messages] = text
      .split('\n')
      .slice(0, -1)
      .map((line) => JSON.parse(line))
    if (!meta) continue
    assert.ok(
      messages.every((m) => m.type === 'control_request'),
      'Unexpected non-control message',
    )
    records.push({ ...meta, requests: messages.map((m) => m.request.subtype) })
  }
  return records
}

function running(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    if (e.code !== 'ESRCH') throw e
    return false
  }
}

let child, browser, page
try {
  await prepare()
  child = spawn(app, ['--global'], { cwd: launch, env, windowsHide: true, stdio: 'ignore' })
  await once(child, 'spawn')
  browser = await waitFor(async () => {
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
  await existingProfile(page)
  // Wait for the handshake without any focus event or user input.
  const initial = await waitFor(async () => {
    assert.equal(child.exitCode, null, 'The isolated instance exited early')
    return (await traces()).find((t) => t.requests.includes('get_settings'))
  }, 'No CLI settings request on the untouched global history page')
  assert.deepEqual(initial.requests.slice(0, 2), ['initialize', 'get_settings'])
  assert.notEqual(initial.cwd.toLowerCase(), launch.toLowerCase())
  assert.notEqual(initial.cwd.toLowerCase(), project.toLowerCase())
  assert.ok(initial.args.includes('--safe-mode'))
  assert.ok(initial.args.includes('--no-session-persistence'))
  assert.equal(initial.args[initial.args.indexOf('--setting-sources') + 1], 'user')
  assert.equal(initial.args[initial.args.indexOf('--tools') + 1], '')
  assert.ok(!initial.args.includes('--resume'))

  const recent = page.locator('.landing .recent-item').filter({ hasText: 'Landing test' })
  await recent.waitFor()
  assert.equal(await page.locator('.composer, dialog[open], .settings').count(), 0)
  await page.locator('.history .settings-link').click()
  const badge = page.locator('.settings .kernel-version').filter({ hasText: version })
  await badge.waitFor()
  assert.equal(await badge.getAttribute('title'), mock)
  await page.locator('header .settings-top .back').click()
  await page.locator('.settings').waitFor({ state: 'detached' })
  assert.ok(running(initial.pid), 'The global CLI stopped while still on the landing page')
  await recent.click()
  await page.locator('.composer .model').filter({ hasText: 'project-model' }).waitFor()
  await waitFor(() => !running(initial.pid), 'Global CLI still running after project selection')
  const records = await traces()
  assert.equal(records.length, 2, 'Expected one global CLI and one project CLI')
  const active = records.find((t) => t.pid !== initial.pid)
  assert.equal(active.cwd, project)
  assert.ok(active.requests.includes('get_settings') && running(active.pid))
  console.log('Global handshake, startup isolation, settings and project handoff passed.')
} finally {
  if (page && !page.isClosed())
    await page
      .evaluate(() => {
        void window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: 'main' })
      })
      .catch(() => {})
  await browser?.close().catch(() => {})
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit')
    await Promise.race([exit, sleep(4000, null, { ref: false })])
    if (child.exitCode === null) child.kill()
    await exit
  }
  assert.equal(dirname(root), temp)
  assert.ok(basename(root).startsWith('ccg-landing-'))
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
}
