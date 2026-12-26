// Windows · node scripts/onboarding-smoke.mjs
// New, isolated Edge profiles. All checks, installs, credentials and chats stay in memory.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const latest = '999.0.0'
const home = 'C:\\Users\\Mock User\\.claude'
const provider = { baseUrl: 'https://mock.example.test', apiKey: 'mock-key-only-in-memory' }

function desktop({ scenario, version, latest, home, secret }) {
  if (scenario === 'legacy') localStorage.setItem('cf:theme', 'system')
  if (scenario === 'rerun') localStorage.setItem('cf:defaultProject', 'D:\\My project')
  const info = { path: 'C:\\Mock\\claude.exe', version: '2.1.1', channel: 'latest' }
  const newer = scenario === 'legacy' || (scenario === 'update' && !sessionStorage.restarted)
  let installed = scenario !== 'install'
  let configured = installed && scenario !== 'connection'
  const callbacks = []
  const events = {}
  const fixture = (window.fixture = {
    calls: [],
    starts: [],
    sent: [],
    updates: [],
    fetched: [],
    saved: [],
    prepared: [],
    leaked: false,
  })
  const write = Storage.prototype.setItem
  Storage.prototype.setItem = function (key, value) {
    if (String(value).includes(secret)) fixture.leaked = true
    write.call(this, key, value)
  }
  function reply(generation, request_id, data = {}) {
    const response = { request_id, subtype: 'success', response: data }
    const message = { type: 'control_response', response }
    queueMicrotask(() => events['cli-event']({ payload: { generation, message } }))
  }
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: (fn) => callbacks.push(fn) - 1,
    async invoke(command, args = {}) {
      fixture.calls.push(command)
      switch (command) {
        case 'plugin:event|listen':
          events[args.event] = callbacks[args.handler]
          return args.handler
        case 'window_in_foreground':
          return true
        case 'launch_args':
          return { mode: 'global', cwd: 'D:\\Mock' }
        case 'default_workspace':
          return 'C:\\Users\\Mock User\\.ccg\\default-workspace'
        case 'list_sessions':
          return scenario === 'legacy'
            ? [{ id: 'recent', title: 'Existing chat', cwd: 'D:\\Mock', updated: Date.now() }]
            : []
        case 'take_launches':
          return []
        case 'check_ccg_update':
          return { latest: newer ? latest : version, available: newer }
        case 'download_ccg_update':
        case 'install_ccg_update':
          fixture.updates.push([command, args.expectedVersion])
          return { latest, available: command === 'download_ccg_update' }
        case 'restart_ccg':
          fixture.updates.push([command, args.expectedVersion])
          fixture.pendingStartup = args.pendingStartup
          sessionStorage.restarted = 'yes'
          return
        case 'cli_info':
          if (!installed) throw 'missing'
          return info
        case 'check_cli_update':
          return scenario === 'legacy' ? '2.1.2' : info.version
        case 'install_cli':
          args.progress.onmessage({ stage: 'downloading', percent: 42 })
          await new Promise((resolve) => (fixture.finishInstall = resolve))
          installed = true
          return { info, result: 'installed' }
        case 'claude_configured':
          return configured
        case 'provider_models':
          fixture.fetched.push(args)
          if (args.apiKey === 'rejected') throw 'unauthorized'
          if (scenario === 'connection') throw 'network'
          return ['mock-large', 'provider/' + 'mock-medium-'.repeat(10), 'mock-small']
        case 'configure_claude':
          fixture.saved.push(args)
          configured = true
          return
        case 'list_claude_files':
          return [
            { scope: 'user', key: 'user/CLAUDE.md', name: 'CLAUDE.md', path: home + '\\CLAUDE.md' },
          ]
        case 'prepare_instruction_directory':
          fixture.prepared.push(args.path)
          return home
        case 'cli_trust':
          return false
        case 'start_landing_cli':
        case 'start_cli':
          fixture.starts.push(args)
          reply(args.generation, 'ccg-init', { claude_code_version: info.version })
          return info.path
        case 'send_cli':
          if (args.message.type === 'user') fixture.sent.push(args.message.message.content)
          else reply(args.generation, args.message.request_id)
      }
    },
  }
}

async function run(browser, base, scenario) {
  const zh = scenario === 'install' || scenario === 'update'
  const page = await browser.newPage({
    locale: zh ? 'zh-CN' : 'en-US',
    colorScheme: scenario === 'connection' ? 'dark' : 'light',
    reducedMotion: scenario === 'connection' ? 'reduce' : 'no-preference',
    viewport: scenario === 'connection' ? { width: 440, height: 600 } : { width: 1024, height: 760 },
    serviceWorkers: 'block',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  await page.route('**/*', (route) =>
    route.request().url().startsWith(base) ? route.continue() : route.abort(),
  )
  await page.addInitScript(desktop, { scenario, version, latest, home, secret: provider.apiKey })
  const welcome = page.locator('section.welcome')
  const settled = () =>
    page.waitForFunction(() => {
      const pages = document.querySelectorAll('section.welcome .page')
      return (
        pages.length === 1 &&
        !pages[0].getAnimations().length &&
        !document.querySelector('section.welcome img').getAnimations().length
      )
    })
  const centered = async () => {
    const panel = await welcome.locator('.stack').boundingBox()
    const { width, height } = page.viewportSize()
    assert.ok(Math.abs(panel.x + panel.width / 2 - width / 2) < 1)
    assert.ok(Math.abs(panel.y + panel.height / 2 - height / 2) < 1)
  }
  const button = (name) => welcome.getByRole('button', { name, exact: true })
  const greeting = page.locator('.landing .greeting')
  const enterHome = async (action) => {
    // Start sampling before the click so Playwright sees the first greeting frame.
    const [first] = await Promise.all([
      page.waitForFunction(() => {
        const el = document.querySelector('.landing .greeting')
        if (!el) return
        const masked = el.querySelectorAll('span[data-glyph]')
        return {
          text: el.textContent,
          label: el.getAttribute('aria-label'),
          masked: Array.from(masked, (span) => span.textContent).join(''),
        }
      }),
      button(action).click(),
    ])
    const text = 'Nice to meet you!'
    assert.deepEqual(await first.jsonValue(), {
      text,
      label: text,
      masked: scenario === 'skip' ? text.replaceAll(' ', '') : '',
    })
  }
  const dot = page.locator('.settings-link .unread-dot')
  const fixture = () => page.evaluate(() => window.fixture)
  const stage = () => page.evaluate(() => localStorage.getItem('cf:onboarding'))
  const capture = async (step) => {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: '.qa/welcome-' + step + '.png', animations: 'disabled' })
  }
  await page.goto(base, { timeout: 45000 })
  if (scenario === 'rerun') {
    await page.locator('.landing .center img').waitFor()
    assert.equal(await welcome.count(), 0)
    assert.ok(!(await fixture()).calls.includes('claude_configured'))
  } else if (scenario === 'legacy') {
    await dot.waitFor()
    await page.locator('.landing .recent-item').waitFor()
    assert.equal(await page.locator('.greeting').count(), 0)
    assert.equal(await welcome.count(), 0)
    assert.ok(!(await fixture()).calls.includes('claude_configured'))
    await page.locator('.settings-link').click()
    await page.locator('[data-page="general"] .unread-dot').waitFor()
    await page.locator('.ccg .product .unread-dot').waitFor()
    await page.locator('.kernel .product .unread-dot').waitFor()
    assert.deepEqual((await fixture()).updates, [])
    await page.locator('.kernel').scrollIntoViewIfNeeded()
    await capture('updates')
    await page.reload()
    await dot.waitFor()
    const { calls } = await fixture()
    assert.ok(!calls.includes('check_cli_update') && !calls.includes('check_ccg_update'))
  } else if (scenario === 'update') {
    const restart = button('更新并重启')
    await restart.waitFor()
    assert.deepEqual((await fixture()).updates, [])
    await capture('update')
    await restart.click()
    await page.waitForFunction(() => sessionStorage.restarted)
    assert.equal((await fixture()).pendingStartup, true)
    assert.deepEqual((await fixture()).updates, [
      ['download_ccg_update', latest],
      ['install_ccg_update', latest],
      ['restart_ccg', latest],
    ])
    assert.equal(await stage(), 'started')
    await page.reload()
    await button('开始优化').waitFor()
    assert.deepEqual((await fixture()).starts, [])
  } else if (scenario === 'install') {
    await button('安装 Claude Code').waitFor()
    await settled()
    const mark = welcome.locator('img')
    const origin = await mark.boundingBox()
    // Sample live frames between screenshots, which disable animations.
    const horizontalTurn = async (trigger, next) => {
      await welcome.evaluate((root) => {
        const img = root.querySelector('img')
        const outgoing = root.querySelector('.page')
        const startX = outgoing.getBoundingClientRect().x
        const frames = (window.turnFrames = [])
        function sample() {
          if (!outgoing.isConnected) return
          const incoming = root.querySelector('.page:not([inert])')
          const left = outgoing.getBoundingClientRect().x - startX
          const right = incoming.getBoundingClientRect().x - startX
          const oldY = outgoing.querySelector('h1').getBoundingClientRect().y
          const newY = incoming.querySelector('h1').getBoundingClientRect().y
          const mark = img.getBoundingClientRect().toJSON()
          frames.push({ left, right, oldY, newY, inert: outgoing.inert, mark })
          requestAnimationFrame(sample)
        }
        sample()
      })
      await trigger()
      await next.waitFor()
      await settled()
      const finalY = (await welcome.locator('h1').boundingBox()).y
      const frames = await page.evaluate(() => window.turnFrames)
      assert.ok(frames.some((f) => f.inert && f.left < -10 && f.right > 10))
      for (const { mark, oldY, newY, inert } of frames) {
        // The logo may move vertically. Each heading keeps its own screen Y.
        for (const key of ['x', 'width', 'height']) {
          assert.ok(Math.abs(mark[key] - origin[key]) < 0.01, `Logo ${key} changed to ${mark[key]}`)
        }
        assert.ok(Math.abs(oldY - frames[0].oldY) < 0.1, `Outgoing Y ${frames[0].oldY} → ${oldY}`)
        if (inert) assert.ok(Math.abs(newY - finalY) < 0.1, `Incoming Y ${newY} → ${finalY}`)
      }
      await centered()
    }
    await centered()
    assert.ok(!(await fixture()).calls.includes('install_cli'))
    await capture('install')
    await button('安装 Claude Code').click()
    await welcome.getByRole('progressbar').filter({ hasText: '42%' }).waitFor()
    assert.deepEqual(await mark.boundingBox(), origin)
    const url = welcome.locator('#base-url')
    await horizontalTurn(() => page.evaluate(() => window.fixture.finishInstall()), url)
    const modelInput = welcome.locator('#model-id')
    assert.equal(await modelInput.count(), 0)
    await url.hover()
    await url.fill('   ')
    await page.mouse.move(0, 0)
    assert.equal(await modelInput.count(), 0)
    await url.hover()
    await url.fill(provider.baseUrl)
    assert.equal(await modelInput.count(), 0)
    await page.mouse.move(0, 0)
    await modelInput.waitFor()
    await url.clear()
    await modelInput.waitFor({ state: 'detached' })
    await url.fill(provider.baseUrl)
    await url.press('Tab')
    await modelInput.waitFor()
    const key = welcome.locator('#api-key')
    assert.equal(await key.getAttribute('type'), 'password')
    await key.fill('rejected')
    await welcome.locator('button.fetch').click()
    await welcome.getByRole('alert').waitFor()
    await welcome.locator('#model-id').fill('manual')
    await welcome.locator('#model-id').press('Enter')
    assert.ok(await welcome.locator('button[type=submit]').isDisabled())
    assert.deepEqual((await fixture()).saved, [])
    await key.fill(provider.apiKey)
    await welcome.locator('button.fetch').click()
    const choices = welcome.locator('.models input[type=checkbox]')
    await choices.nth(2).waitFor()
    await choices.nth(0).check()
    await choices.nth(1).check()
    await choices.nth(1).uncheck()
    await choices.nth(2).check()
    assert.ok(await welcome.locator('.models').evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.ok(await welcome.locator('.page').evaluate((el) => el.scrollHeight <= el.clientHeight))
    await capture('models')
    await centered()
    await horizontalTurn(() => welcome.locator('button[type=submit]').click(), button('开始优化'))
    const { fetched, saved, starts, leaked, calls } = await fixture()
    assert.equal(calls.filter((c) => c === 'install_cli').length, 1)
    assert.deepEqual(fetched, [{ ...provider, apiKey: 'rejected' }, provider])
    assert.deepEqual(saved, [{ ...provider, models: ['mock-large', 'mock-small'] }])
    assert.deepEqual(starts, [])
    assert.ok(!leaked)
    assert.ok(
      await page.evaluate(
        (key) => !JSON.stringify([localStorage, sessionStorage]).includes(key),
        provider.apiKey,
      ),
    )
  } else if (scenario === 'connection') {
    await welcome.locator('#base-url').waitFor()
    await settled()
    assert.ok(!(await fixture()).calls.includes('install_cli'))
    assert.ok(await welcome.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await capture('connection')
    // A deferred setup stays reachable from Settings, including with a
    // provider that doesn't expose a models endpoint.
    await enterHome('Set up later')
    assert.equal(await stage(), 'connection')
    await greeting.waitFor()
    assert.equal(await greeting.locator('[data-glyph]').count(), 0)
    assert.equal(await greeting.evaluate((el) => el.getAnimations({ subtree: true }).length), 0)
    await page.keyboard.press('Control+,')
    await page.getByRole('button', { name: 'Resume setup' }).click()
    await welcome.locator('#base-url').fill(provider.baseUrl)
    await welcome.locator('#api-key').fill(provider.apiKey)
    await welcome.locator('button.fetch').click()
    await welcome.getByRole('alert').waitFor()
    await welcome.locator('#model-id').fill('manual')
    await welcome.locator('button[type=submit]').click()
    await button('Optimize now').waitFor()
    assert.equal(await welcome.locator('.page').count(), 1)
    assert.equal(await welcome.locator('.page').evaluate((el) => el.getAnimations().length), 0)
    assert.deepEqual((await fixture()).saved, [{ ...provider, models: ['manual'] }])
    await button('Skip').click()
    await page.locator('.settings').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Resume setup' }).count(), 0)
  } else {
    await button('Optimize now').waitFor()
    const { starts, calls } = await fixture()
    assert.deepEqual(starts, [])
    assert.equal(calls.filter((c) => c === 'check_ccg_update').length, 1)
    assert.ok(calls.includes('claude_configured'))
    assert.ok(!calls.includes('install_cli') && !calls.includes('configure_claude'))
    if (scenario === 'skip') {
      await capture('optimize')
      await enterHome('Skip')
      await dot.waitFor()
      assert.equal(await stage(), 'instructions')
      await page.locator('.landing .center img').waitFor()
      await page.getByRole('heading', { name: 'Nice to meet you!' }).waitFor()
      assert.equal(await page.locator('.history-button').getAttribute('aria-expanded'), 'true')
      assert.equal(await page.locator('.landing button').count(), 0)
      await greeting.locator('[data-glyph]').first().waitFor({ state: 'detached' })
      assert.equal(await greeting.textContent(), 'Nice to meet you!')
      await capture('home')
      await page.reload()
      await dot.waitFor()
      assert.equal(await welcome.count(), 0)
      await page.locator('.settings-link').click()
      await page.locator('[data-page="instructions"] .unread-dot').waitFor()
      await page.locator('[data-page="instructions"]').click()
      await page.locator('.settings-label .unread-dot').waitFor()
      await capture('reminder')
      await page.getByRole('button', { name: 'CCG instructions' }).click()
      await page.getByRole('button', { name: 'Dismiss reminder' }).click()
      assert.equal(await stage(), 'done')
      // The reminder is acknowledged before the modal releases Escape to settings.
      await page.locator('.settings dialog').waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
      await page.locator('.settings').waitFor({ state: 'hidden' })
      assert.equal(await dot.count(), 0)
    } else {
      await button('Optimize now').click()
      const trust = page.getByRole('button', { name: 'Trust folder and continue' })
      await trust.waitFor()
      const pending = await fixture()
      assert.deepEqual(pending.prepared, [home + '\\CLAUDE.md'])
      assert.deepEqual(pending.starts, [])
      assert.deepEqual(pending.sent, [])
      await trust.click()
      await page.waitForFunction(() => window.fixture.sent.length > 0)
      const chat = await fixture()
      assert.deepEqual(
        chat.starts.map((s) => s.cwd),
        [home],
      )
      assert.equal(chat.sent.length, 1)
      const template = readFileSync('src/lib/settings/instructions.en.md', 'utf8').trim()
      assert.equal(chat.sent[0][0].text, template.replace('{{file}}', home + '\\CLAUDE.md'))
      assert.equal(await stage(), 'done')
    }
  }
  // Both a migrated profile and one that explicitly dismissed the reminder
  // can revisit setup without opting back into reminders or changing Claude.
  if (scenario === 'rerun' || scenario === 'skip') {
    await page.locator('.settings-link').click()
    await page.locator('[data-page="about"]').click()
    const rerun = page.locator('button.rerun-setup')
    const exit = page.locator('header button.exit-setup')
    await rerun.waitFor()
    if (scenario === 'rerun') await capture('about')
    const before = await fixture()
    for (const leave of [button('Skip'), exit]) {
      await rerun.click()
      await button('Optimize now').waitFor()
      await page.locator('.settings').waitFor({ state: 'hidden' })
      await exit.waitFor()
      await leave.click()
      await welcome.waitFor({ state: 'hidden' })
      await page.locator('[data-page="about"][aria-current="page"]').waitFor()
      assert.equal(await page.locator('[data-page="instructions"] .unread-dot').count(), 0)
    }
    const after = await fixture()
    const calls = after.calls.slice(before.calls.length)
    for (const probe of ['cli_info', 'claude_configured'])
      assert.equal(calls.filter((name) => name === probe).length, 2, probe)
    for (const command of [
      'check_ccg_update',
      'check_cli_update',
      'install_cli',
      'update_cli',
      'save_claude_file',
    ])
      assert.ok(!calls.includes(command), command)
    assert.deepEqual(after.saved, [])
    assert.deepEqual(after.prepared, [])
    assert.deepEqual(after.starts, before.starts)
    if (scenario === 'rerun')
      assert.equal(
        await page.evaluate(() => localStorage.getItem('cf:defaultProject')),
        'D:\\My project',
      )
    else assert.equal(await stage(), 'done')
    await page.keyboard.press('Escape')
    await page.locator('.settings').waitFor({ state: 'hidden' })
    assert.equal(await dot.count(), 0)
  }
  assert.deepEqual(errors, [])
  await page.close()
  console.log('Onboarding', scenario, 'passed')
}

const server = await createServer({
  cacheDir: '.qa/onboarding-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  for (const scenario of ['skip', 'optimize', 'legacy', 'rerun', 'update', 'connection', 'install'])
    await run(browser, server.resolvedUrls.local[0], scenario)
} finally {
  await browser?.close()
  await server.close()
}
