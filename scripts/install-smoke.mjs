// Windows: node scripts/install-smoke.mjs
// Run the desktop UI in an isolated browser. No native host, installer, shell,
// registry access, credentials or external network requests are used here.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dir = '.qa/portable0429'

function mockDesktop({ scenario, mode }) {
  localStorage.setItem('cf:onboarding', 'done')
  const callbacks = []
  let installed = scenario !== 'missing'
  let onEvent
  const info = { path: 'D:\\Test User\\.local\\bin\\claude.exe', version: '9.1.1', channel: 'latest' }
  const state = (window.fixture = {
    installs: [],
    updates: [],
    starts: [],
    reads: 0,
    checks: 0,
    connected: 0,
  })
  function reply(generation, request_id, response) {
    const message = { type: 'control_response', response: { request_id, subtype: 'success', response } }
    queueMicrotask(() => onEvent({ payload: { generation, message } }))
  }
  window.isTauri = true
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: (fn) => callbacks.push(fn) - 1,
    async invoke(cmd, args = {}) {
      switch (cmd) {
        case 'plugin:event|listen':
          if (args.event === 'cli-event') onEvent = callbacks[args.handler]
          return args.handler
        case 'launch_args':
          return { mode, cwd: 'D:\\demo' }
        case 'default_workspace':
          return 'D:\\demo'
        case 'take_launches':
        case 'list_sessions':
          return []
        case 'window_in_foreground':
        case 'cli_trust':
          return true
        case 'start_landing_cli':
        case 'start_cli':
          state.starts.push(cmd)
          if (!installed) throw 'missing'
          reply(args.generation, 'ccg-init', { claude_code_version: info.version })
          return info.path
        case 'send_cli':
          if (args.message.request?.subtype === 'get_settings') state.connected++
          reply(args.generation, args.message.request_id, { applied: { model: 'mock' } })
          return
        case 'cli_info':
          state.reads++
          if (!installed) throw 'missing'
          if (scenario === 'unreadable') throw 'verify'
          return { ...info }
        case 'check_cli_update':
          state.checks++
          return '9.1.2'
        case 'install_cli': {
          const { progress, ...request } = args
          state.installs.push(request)
          progress.onmessage({ stage: 'downloading' })
          await new Promise((resolve, reject) => {
            state.finish = (success) => {
              delete state.finish
              if (success) resolve()
              else reject('network')
            }
          })
          installed = true
          return { info: { ...info }, result: 'installed' }
        }
        case 'update_cli': {
          const { progress, ...request } = args
          state.updates.push(request)
          progress.onmessage({ stage: 'installing', percent: 48 })
          await new Promise((resolve) => (state.finishUpdate = resolve))
          return { info: { ...info, version: '9.1.2' }, result: 'updated' }
        }
      }
    },
  }
}

async function run(browser, base, zh, scenario) {
  const mode = zh ? 'global' : 'new'
  const page = await browser.newPage({
    locale: zh ? 'zh-CN' : 'en-US',
    viewport: { width: zh ? 880 : 520, height: 800 },
    colorScheme: zh ? 'light' : 'dark',
    serviceWorkers: 'block',
  })
  const exceptions = []
  page.on('pageerror', (e) => exceptions.push(e.message))
  page.setDefaultTimeout(8000)
  await page.route('**/*', (route) =>
    route.request().url().startsWith(base) ? route.continue() : route.abort(),
  )
  await page.addInitScript(mockDesktop, { mode, scenario })
  await page.goto(base, { timeout: 30000 })
  await page.waitForFunction(() => window.fixture.starts.length > 0)
  const panel = page.locator('.settings')
  const button = panel.locator('.kernel-update')
  const version = panel.locator('.kernel-version')
  const capture = (state) =>
    page.screenshot({
      path: dir + '/install-' + state + (zh ? '-zh' : '-en') + '.png',
      animations: 'disabled',
    })
  async function open(fromHint = false) {
    if (fromHint) {
      const link = page.locator('.toast.setup .setup-link')
      await link.waitFor()
      await capture('hint')
      await link.click()
    } else await page.keyboard.press('Control+,')
    await panel.locator('[data-page="general"][aria-current="page"]').waitFor()
    await button.waitFor()
    await button.scrollIntoViewIfNeeded()
  }
  const calls = () => page.evaluate(() => window.fixture.installs)
  const finish = (ok) => page.evaluate((ok) => window.fixture.finish(ok), ok)
  let bounds
  async function stable() {
    const { geometry, clipped } = await panel.evaluate(async (el) => {
      await document.fonts.ready
      const section = el.querySelector('.settings-scroll > section')
      await Promise.all([el, section].flatMap((n) => n.getAnimations().map((a) => a.finished)))
      const top = section.getBoundingClientRect().top
      const nodes = ['.kernel', '.kernel-update', '.kernel-status'].map((s) => el.querySelector(s))
      return {
        geometry: nodes.map((n) => {
          const { x, y, width, height } = n.getBoundingClientRect()
          return [x, y - top, width, height]
        }),
        clipped: nodes.some((n) => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight),
      }
    })
    assert.ok(!clipped, 'Clipped install label')
    bounds ??= geometry
    assert.deepEqual(geometry, bounds, 'Settings moved during installation')
  }
  await open(scenario === 'missing')
  if (scenario === 'unreadable') {
    // Failure to read a local version is not evidence that the CLI is absent.
    await button.filter({ hasText: /重试|retry/i }).waitFor()
    const reads = await page.evaluate(() => window.fixture.reads)
    await button.click()
    await page.waitForFunction((reads) => window.fixture.reads === reads + 1, reads)
    assert.deepEqual(await calls(), [])
    assert.deepEqual(await page.evaluate(() => window.fixture.updates), [])
  } else if (scenario === 'installed') {
    await button.filter({ hasText: '9.1.2' }).waitFor()
    await button.click()
    const meter = button.getByRole('progressbar')
    await meter.filter({ hasText: '48%' }).waitFor()
    assert.equal(await meter.getAttribute('aria-valuenow'), '48')
    await stable()
    await capture('progress')
    await page.evaluate(() => window.fixture.finishUpdate())
    await version.filter({ hasText: '9.1.2' }).waitFor()
    assert.equal(await meter.count(), 0)
    assert.deepEqual(await calls(), [])
    assert.deepEqual(await page.evaluate(() => window.fixture.updates), [
      { expectedPath: 'D:\\Test User\\.local\\bin\\claude.exe' },
    ])
  } else {
    await button.filter({ hasText: zh ? '一键安装' : 'Install CLI' }).waitFor()
    await stable()
    await capture('ready')
    assert.deepEqual(await calls(), [])
    assert.equal(await page.evaluate(() => window.fixture.checks), 0)
    const before = await page.evaluate(() => window.fixture.reads)
    await panel.locator('.kernel-check').click()
    assert.equal(await page.evaluate(() => window.fixture.reads), before + 1)
    assert.deepEqual(await calls(), [])
    await button.evaluate((el) => {
      el.click()
      el.click()
    })
    await page.waitForFunction(() => window.fixture.finish !== undefined)
    assert.ok(await button.isDisabled())
    assert.ok(await panel.locator('.kernel-check').isDisabled())
    await stable()
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    await open()
    assert.ok(await button.isDisabled())
    const meter = button.getByRole('progressbar')
    await meter.filter({ hasText: zh ? '下载中' : 'Downloading' }).waitFor()
    assert.equal(await meter.getAttribute('aria-valuenow'), null)
    assert.deepEqual(await calls(), [{}])
    await finish(false)
    await button.filter({ hasText: /重试|retry/i }).waitFor()
    await stable()
    await button.hover()
    await panel
      .locator('#kernel-detail')
      .filter({ hasText: /网络|connection/i })
      .waitFor()
    await capture('failure')
    await button.click()
    await page.waitForFunction(() => !!window.fixture.finish)
    await finish(true)
    await version.filter({ hasText: '9.1.1' }).waitFor()
    await stable()
    await capture('success')
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => window.fixture.connected > 0)
    assert.equal(await page.locator('.toast:visible').count(), 0)
    assert.deepEqual(await calls(), [{}, {}])
    assert.deepEqual(await page.evaluate(() => window.fixture.updates), [])
    assert.equal(await page.evaluate(() => window.fixture.connected), 1)
  }
  assert.deepEqual(exceptions, [])
  await page.close()
  console.log(mode, scenario, 'passed')
}

const server = await createServer({
  cacheDir: dir + '/install-cache',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  for (const zh of [true, false]) {
    for (const scenario of ['missing', 'installed', 'unreadable'])
      await run(browser, server.resolvedUrls.local[0], zh, scenario)
  }
} finally {
  await browser?.close()
  await server.close()
}
