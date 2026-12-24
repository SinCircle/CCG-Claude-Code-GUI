// The desktop suites use the installed CLI with a separate project, settings and WebView profile.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// Only called on a disposable WebView profile. First-run paths are exercised
// separately by onboarding-smoke so the other suites can test ordinary launches.
export async function seedProfile(page, project) {
  await page.locator('.layout').waitFor({ state: 'attached' })
  return page.evaluate((cwd) => {
    if (localStorage.getItem('cf:onboarding') === 'done') return false
    localStorage.setItem('cf:onboarding', 'done')
    if (cwd) localStorage.setItem('cf:defaultProject', cwd)
    return true
  }, project)
}

export async function existingProfile(page, project) {
  if (await seedProfile(page, project)) await page.reload()
}

export async function desktopSmoke(run) {
  mkdirSync('.qa', { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), 'ccg-ui-'))
  const env = {
    ...process.env,
    CCG_TEST_DISABLE_NOTIFICATIONS: '1',
    TEMP: profile,
    TMP: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
    WEBVIEW2_USER_DATA_FOLDER: profile,
  }
  const child = spawn(
    process.execPath,
    [
      'src-tauri/src/bridge/mock-api.mjs',
      '--gui',
      process.argv[2] || 'src-tauri/target/release/ccg.exe',
    ],
    { env, windowsHide: true },
  )
  child.stderr.on('data', (d) => console.log(String(d)))
  let cwd = ''
  child.stdout.on('data', (d) => {
    const path = String(d).match(/Test folder: (.+?) *\n/)
    if (path) cwd = path[1].trim()
  })
  let browser, page
  const screenshot = async (name) => {
    await sleep(240)
    await page.screenshot({ scale: 'device', path: '.qa/' + name + '.png' })
  }
  const errors = []
  try {
    for (let i = 0; i < 110; i++) {
      await sleep(120)
      try {
        const [port, route] = readFileSync(join(profile, 'EBWebView', 'DevToolsActivePort'), 'utf8')
          .trim()
          .split(/\r?\n/)
        if (route) {
          browser = await chromium.connectOverCDP('ws://127.0.0.1:' + port + route)
          break
        }
      } catch {}
    }
    if (!browser) throw Error('No WebView started')
    for (let i = 0; i < 100; i++) {
      page = browser
        .contexts()[0]
        ?.pages()
        .find((p) => p.url().includes('tauri.localhost'))
      if (page) break
      await sleep(100)
    }
    if (!page) throw Error('Missing app page')
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => {
      errors.push(String(e))
      console.log('pageerror', e)
    })
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) console.log('console', m.text().slice(0, 260))
    })
    await existingProfile(page, cwd)
    await run({ page, screenshot, cwd, profile, env })
    assert.equal(errors.length, 0)
    console.log('UI smoke checks complete.')
  } catch (e) {
    console.log(e.stack || String(e))
    if (page && !page.isClosed()) {
      console.log((await page.locator('body').innerText()).slice(0, 1200))
      await screenshot('failed')
    }
    process.exitCode = 1
  } finally {
    if (page)
      await page
        .evaluate(() => {
          void window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: 'main' })
        })
        .catch(() => {})
    await browser?.close().catch(() => {})
    if (child.exitCode === null && child.signalCode === null)
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(8000, null, { ref: false })])
    if (child.exitCode === null && child.signalCode === null) {
      console.error('The isolated application did not exit after window destruction')
      process.exitCode = 1
      child.kill()
    }
  }
}
