// node scripts/benchmark.mjs [path-to-custom-protocol-build]
// Windows only. Real, read-only sessions; no prompts, clicks, keystrokes or snapshots.
// Each sample uses a dedicated WebView2 profile with onboarding already complete.
// The preparation launch is not timed. OS disk caches are not flushed.
import { chromium } from 'playwright-core'
import { seedProfile } from './desktop-smoke.mjs'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { join, basename, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') throw Error('This benchmark requires Windows and WebView2.')
const repo = fileURLToPath(new URL('../', import.meta.url))
const source = resolve(process.argv[2] || join(repo, 'src-tauri/target/release/ccg.exe'))
const temp = resolve(tmpdir())
const scratch = await mkdtemp(join(temp, 'ccg-benchmark-'))
const exe = join(scratch, 'ccg.exe')
const execute = promisify(execFile)
const timestamp = () => performance.timeOrigin + performance.now()

// Port 0 lets Chromium atomically bind a free port. Use the browser's own random
// websocket path from this trial's profile, never probe or attach to other browsers.
async function connect(profile, child) {
  const deadline = timestamp() + 15000
  while (timestamp() < deadline && child.exitCode === null) {
    for (const folder of [join(profile, 'EBWebView'), profile]) {
      const data = await readFile(join(folder, 'DevToolsActivePort'), 'utf8').catch(() => '')
      const [port, route] = data.trim().split(/\r?\n/)
      if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[\da-f-]+$/i.test(route || '')) continue
      return chromium.connectOverCDP(`ws://127.0.0.1:${port}${route}`, { timeout: 5000 })
    }
    await sleep(8)
  }
  throw Error('WebView2 in the isolated test profile did not start.')
}

// A late CDP attachment gives an upper bound, never a backdated ready time.
async function observe(page, mode) {
  return page.evaluate(
    (mode) =>
      new Promise((resolve, reject) => {
        const attached = performance.now()
        const observer = new MutationObserver(check)
        const timeout = setTimeout(() => {
          observer.disconnect()
          reject(Error('Ready controls did not appear.'))
        }, 12000)
        observer.observe(document, { subtree: true, childList: true, attributes: true })
        let initial = true
        check()
        initial = false
        function check() {
          const history = mode === 'global'
          const input = document.querySelector(history ? '.searchbox input' : 'textarea')
          if (!input || input.readOnly || input.disabled || !input.getClientRects().length) return
          if (history && !document.querySelector('.session .main, .items .empty:not(.wait)')) return
          const ready = performance.now()
          const late = initial
          const count = history
            ? Number(
                document.querySelector('.items')?.dataset.count ??
                  document.querySelectorAll('.session').length,
              )
            : undefined
          observer.disconnect()
          clearTimeout(timeout)
          // A hidden window may not paint. Wait briefly for a paint entry, without
          // including that delay in the ready time.
          setTimeout(() => {
            const fcp = performance.getEntriesByName('first-contentful-paint')[0]
            const nav = performance.getEntriesByType('navigation')[0]
            resolve({
              origin: performance.timeOrigin,
              attached,
              late,
              count,
              ready,
              fcp: fcp?.startTime,
              dcl: nav?.domContentLoadedEventEnd,
            })
          }, 650)
        }
      }),
    mode,
  )
}

async function sample(mode, n, prepare = false) {
  const profile = join(scratch, `${mode}-${n}`)
  if (prepare) await mkdir(profile)
  const env = {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
  }
  // Keep auto-connect from running workspace hooks in a trusted developer checkout.
  const args = mode === 'global' ? [] : ['--cwd', scratch]
  const start = timestamp()
  const child = spawn(exe, args, { cwd: scratch, windowsHide: true, stdio: 'ignore', env })
  const ended = new Promise((resolve, reject) => {
    child.once('exit', resolve)
    child.once('error', reject)
  })
  let browser, page
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
    browser = await connect(profile, child)
    const deadline = timestamp() + 12000
    while (!page && timestamp() < deadline) {
      page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url()))
      if (!page) await sleep(6)
    }
    if (!page) throw Error('Missing embedded release page. Build with --features custom-protocol.')
    if (prepare) return await seedProfile(page)
    const metrics = await observe(page, mode)
    const nav = metrics.origin - start
    const result = {
      mode,
      trial: n,
      sessions: metrics.count,
      launchToNavMs: Math.round(nav),
      navToDomMs: Math.round(metrics.dcl),
      navToFcpMs: metrics.fcp == null ? null : Math.round(metrics.fcp),
      launchToFcpMs: metrics.fcp == null ? null : Math.round(nav + metrics.fcp),
      navToObservedReadyMs: Math.round(metrics.ready),
      launchToObservedReadyMs: Math.round(nav + metrics.ready),
      launchToFcpAndReadyMs:
        metrics.fcp == null ? null : Math.round(nav + Math.max(metrics.fcp, metrics.ready)),
      navToProbeMs: Math.round(metrics.attached),
      readyOnAttach: metrics.late,
    }
    console.log(JSON.stringify(result))
    return result
  } finally {
    if (page) {
      await page
        .evaluate(() => {
          void window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: 'main' })
        })
        .catch(() => {})
    }
    await browser?.close().catch(() => {})
    if (child.pid && child.exitCode === null) {
      await Promise.race([ended, sleep(2500, undefined, { ref: false })])
      if (child.exitCode === null) {
        child.kill()
        await ended
        throw Error('The test application needed forced cleanup.')
      }
    }
  }
}

async function checkExit() {
  // Only count processes from our copy/profile. Ignore unrelated user windows.
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const { stdout } = await execute(
    ps,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference = 'Stop'
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
      $owned = @(Get-CimInstance Win32_Process -Filter "Name = 'ccg.exe' OR Name = 'msedgewebview2.exe' OR Name = 'claude.exe'" |
        Where-Object { $_.ExecutablePath -eq $env:CCG_BENCH_EXE -or ($_.CommandLine -and $_.CommandLine.Contains($env:CCG_BENCH_DIR)) })
      if (!$owned.Count) { break }
      Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    $owned.Count
  `,
    ],
    { windowsHide: true, env: { ...process.env, CCG_BENCH_EXE: exe, CCG_BENCH_DIR: scratch } },
  )
  console.log(`Remaining processes for this isolated run: ${stdout.trim()}`)
  if (stdout.trim() !== '0') throw Error('Test processes are still running.')
}

try {
  await copyFile(source, exe)
  const samples = []
  for (let n = 1; n <= 3; n++) {
    for (const mode of ['global', 'new']) {
      await sample(mode, n, true)
      samples.push(await sample(mode, n))
    }
  }
  for (const mode of ['global', 'new']) {
    const rows = samples.filter((s) => s.mode === mode)
    const median = (k) =>
      rows.every((r) => Number.isFinite(r[k])) ? rows.map((r) => r[k]).sort((a, b) => a - b)[1] : null
    console.log(
      JSON.stringify({
        mode,
        medianLaunchToObservedReadyMs: median('launchToObservedReadyMs'),
        medianLaunchToNavMs: median('launchToNavMs'),
        medianNavToObservedReadyMs: median('navToObservedReadyMs'),
        medianLaunchToFcpMs: median('launchToFcpMs'),
        medianLaunchToFcpAndReadyMs: median('launchToFcpAndReadyMs'),
      }),
    )
  }
} finally {
  await checkExit()
  if (dirname(scratch) === temp && /^ccg-benchmark-[A-Za-z0-9]{6}$/.test(basename(scratch))) {
    await rm(scratch, { recursive: true, maxRetries: 4, retryDelay: 200 })
  }
}
