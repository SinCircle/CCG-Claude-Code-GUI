// Windows: node scripts/cli-compat-smoke.mjs [path-to-ccg.exe]
// Exercise real WebView2 startup with two throwaway CLIs, without contacting a provider.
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

for (const legacy of [false, true]) await run(legacy)

async function run(legacy) {
  const root = await mkdtemp(join(temp, 'ccg-cli-compat-'))
  const launch = join(root, 'untrusted launch folder')
  const project = join(root, 'trusted project')
  const profile = join(root, 'webview')
  const config = join(root, '.claude')
  const bin = join(root, '.local', 'bin')
  const mock = join(bin, 'claude.exe')
  // Neither a version number nor --help reliably advertises hidden CLI flags.
  const version = '9.8.217'
  const sessionId = randomUUID()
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
    const row = {
      type: 'user',
      uuid: randomUUID(),
      parentUuid: null,
      sessionId,
      cwd: project,
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: 'Compatibility test' },
    }
    await writeFile(join(folder, sessionId + '.jsonl'), JSON.stringify(row) + '\n')

    const compiler = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const source = String.raw`
$ErrorActionPreference = 'Stop'
$out = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
Add-Type -ReferencedAssemblies System.dll,System.Web.Extensions.dll -OutputAssembly $out -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Web.Script.Serialization;
public class CompatCLI {
  public static void Main(string[] args) {
    const string version = "${version}";
    if (Array.IndexOf(args, "--version") >= 0) { Console.WriteLine(version); return; }
    if (Array.IndexOf(args, "auth") >= 0) return;
    if (Array.IndexOf(args, "--help") >= 0) {
      Console.WriteLine("Usage: claude [options] [command] [prompt]\n  --input-format\n  --output-format");
      return;
    }
    var legacy = bool.Parse("${legacy}");
    var model = Array.IndexOf(args, "--safe-mode") >= 0 ? "landing-model" : "project-model";
    var json = new JavaScriptSerializer();
    var root = AppDomain.CurrentDomain.BaseDirectory;
    var path = Path.Combine(root, Guid.NewGuid() + ".jsonl");
    var cwd = Directory.GetCurrentDirectory();
    string rejected = null;
    if (legacy) foreach (var flag in new[] { "--safe-mode", "--forward-subagent-text" })
      if (Array.IndexOf(args, flag) >= 0) { rejected = flag; break; }
    File.WriteAllText(path, json.Serialize(new { cwd, args, rejected }) + "\n");
    if (rejected != null) {
      Console.Error.WriteLine("error: unknown option '" + rejected + "'");
      Environment.Exit(1);
    }
    string line;
    while ((line = Console.ReadLine()) != null) {
      File.AppendAllText(path, line + "\n");
      var input = json.Deserialize<Dictionary<string, object>>(line);
      if ((string)input["type"] == "user") {
        const string text = "Compatibility reply";
        var content = new[] { new { type = "text", text } };
        var message = new { id = "msg-compat", role = "assistant", content };
        Console.WriteLine(json.Serialize(new { type = "assistant", message }));
        Console.WriteLine(json.Serialize(new { type = "result", subtype = "success", is_error = false, result = text }));
        continue;
      }
      if ((string)input["type"] != "control_request") continue;
      var request = (Dictionary<string, object>)input["request"];
      var action = (string)request["subtype"];
      object response = new object();
      if (action == "initialize") {
        // Keep the first prompt queued until the user has submitted it.
        if (model == "project-model")
          for (var i = 0; i < 500 && !File.Exists(Path.Combine(root, "sent")); ++i)
            System.Threading.Thread.Sleep(20);
        response = new { claude_code_version = version };
      }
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

      records.push({
        ...meta,
        requests: messages.filter((m) => m.type === 'control_request').map((m) => m.request.subtype),
        prompts: messages.filter((m) => m.type === 'user'),
      })
    }
    return records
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
      return chromium
        .connectOverCDP('ws://127.0.0.1:' + port + route, { timeout: 2500 })
        .catch(() => null)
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
    const recent = page.locator('.landing .recent-item').filter({ hasText: 'Compatibility test' })
    await recent.waitFor()
    assert.equal(await page.locator('.composer, dialog[open], .settings').count(), 0)

    await waitFor(
      async () => (await traces()).find((t) => t.rejected || t.requests.includes('get_settings')),
      'No global history startup attempt',
    )
    await page.keyboard.press('Control+,')
    const badge = page.locator('.settings .kernel-version').filter({ hasText: version })
    await badge.waitFor()
    assert.equal(await badge.getAttribute('title'), mock)
    await page.keyboard.press('Escape')
    await page.locator('.settings').waitFor({ state: 'detached' })
    const beforeOpen = await traces()
    assert.equal(beforeOpen.length, 1, 'Never run a fallback session on global history')
    assert.ok(beforeOpen[0].args.includes('--safe-mode'))
    const landingErrors = await page.locator('.toast:visible').allTextContents()
    await recent.click()
    const input = page.locator('.composer textarea')
    await input.fill('Compat hello')
    await input.press('Enter')
    await writeFile(join(bin, 'sent'), '1')
    await page.waitForFunction(() =>
      /Compatibility reply|unknown option.*forward-subagent-text/.test(document.body.innerText),
    )
    const records = await traces()
    const projectErrors = await page.getByText(/unknown option.*forward-subagent-text/).allTextContents()
    const landing = records.filter((t) => t.cwd !== project)
    const sessions = records.filter((t) => t.cwd === project)
    console.log(
      JSON.stringify({
        legacy,
        landingErrors,
        projectErrors,
        rejected: records.map((t) => t.rejected).filter(Boolean),
        prompts: records.flatMap((t) => t.prompts).length,
      }),
    )
    for (const t of landing) {
      assert.notEqual(t.cwd.toLowerCase(), launch.toLowerCase())
      assert.ok(t.args.includes('--safe-mode'), 'Never run an unsafe global fallback')
      assert.ok(t.args.includes('--no-session-persistence'))
      assert.equal(t.args[t.args.indexOf('--setting-sources') + 1], 'user')
      assert.equal(t.args[t.args.indexOf('--tools') + 1], '')
      assert.ok(!t.args.includes('--resume'))
      assert.deepEqual(t.prompts, [])
    }
    assert.deepEqual(landingErrors, [])
    assert.deepEqual(projectErrors, [])
    assert.deepEqual(
      landing.map((t) => t.rejected),
      [legacy ? '--safe-mode' : null],
    )
    const rejected = sessions.filter((t) => t.rejected)
    assert.deepEqual(
      rejected.map((t) => t.rejected),
      legacy ? ['--forward-subagent-text'] : [],
    )
    const active = sessions.filter((t) => !t.rejected)
    assert.equal(active.length, 1, 'Expected a single usable trusted project session')
    const [session] = active
    if (legacy) {
      assert.deepEqual(
        session.args,
        rejected[0].args.filter((arg) => arg !== '--forward-subagent-text'),
        'Retry must preserve all project settings and permissions',
      )
    }
    assert.equal(session.args.includes('--forward-subagent-text'), !legacy)
    assert.equal(session.args[session.args.indexOf('--permission-prompt-tool') + 1], 'stdio')
    assert.equal(session.args[session.args.indexOf('--resume') + 1], sessionId)
    assert.deepEqual(session.requests.slice(0, 2), ['initialize', 'get_settings'])
    assert.equal(records.flatMap((t) => t.prompts).length, 1)
    assert.match(JSON.stringify(session.prompts[0]), /Compat hello/)
    await page.locator('.composer .model').filter({ hasText: 'project-model' }).waitFor()
    await page.getByText('Compatibility reply', { exact: true }).first().waitFor()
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
    assert.ok(basename(root).startsWith('ccg-cli-compat-'))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
  }
}
