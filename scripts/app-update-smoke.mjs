// Windows · node scripts/app-update-smoke.mjs
// Exercise settings, the native window title and the update dialog against an in-memory desktop.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const latest = '999.0.0'
const minute = 60_000
const hour = 60 * minute
const check = ['check_ccg_update']
const download = ['download_ccg_update', latest]
const install = ['install_ccg_update', latest]
const restart = ['restart_ccg', latest]

function desktop({ version, latest }) {
  localStorage.setItem('cf:onboarding', 'done')
  const scenario = sessionStorage.getItem('scenario') ?? 'hold'
  sessionStorage.setItem('scenario', 'available')
  const callbacks = []
  const events = {}
  const relaunch = JSON.parse(sessionStorage.getItem('relaunch') || 'null')
  const test = (window.fixture = {
    sends: [],
    starts: [],
    hold: scenario === 'hold',
    current: scenario === 'current',
    offline: scenario === 'offline',
    calls: [],
    cliCalls: [],
    cliLatest: '1.2.3',
    titles: [],
    focused: scenario !== 'tray',
    focus(focused) {
      test.focused = focused
      events['ccg-foreground']({ payload: focused })
    },
  })
  function emit(generation, message) {
    events['cli-event']({ payload: { generation, message } })
  }
  function reply(generation, request_id) {
    const response = { request_id, subtype: 'success', response: {} }
    queueMicrotask(() => emit(generation, { type: 'control_response', response }))
  }
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: (fn) => callbacks.push(fn) - 1,
    async invoke(command, args = {}) {
      switch (command) {
        case 'plugin:event|listen':
          events[args.event] = callbacks[args.handler]
          return args.handler
        case 'window_in_foreground':
          return test.focused
        case 'previous_ccg_version':
          return sessionStorage.getItem('previous')
        case 'plugin:window|set_title':
          test.titles.push(args.value)
          return
        case 'launch_args':
          return relaunch?.launch ?? { mode: 'new', cwd: 'D:\\Mock\\Project' }
        case 'take_update_recovery_key':
          return sessionStorage.getItem('recoveryKey')
        case 'is_project_folder':
          return true
        case 'read_session':
          return relaunch?.transcripts[args.id] ?? []
        case 'default_workspace':
          return 'D:\\Mock\\Project'
        case 'take_launches':
          return []
        case 'list_sessions':
          return relaunch?.rows ?? []
        case 'cli_info':
          return { path: 'D:\\Mock\\claude.exe', version: '1.2.3', channel: 'latest' }
        case 'update_cli':
        case 'install_cli':
        case 'check_cli_update':
          test.cliCalls.push(command)
          if (test.offline) throw 'network'
          return test.cliLatest
        case 'start_cli':
          test.starts.push(args)
          reply(args.generation, 'ccg-init')
          return 'D:\\Mock\\claude.exe'
        case 'send_cli':
          if (args.message.type === 'user') {
            test.sends.push(args.message)
            test.receive = (message) => emit(args.generation, message)
            test.finish = () =>
              emit(args.generation, { type: 'result', subtype: 'success', result: 'Done' })
          } else reply(args.generation, args.message.request_id)
          return
        case 'check_ccg_update':
          test.calls.push([command])
          if (test.offline) throw 'network'
          if (test.hold) await new Promise((resolve) => (test.release = resolve))
          return test.current ? { latest: version, available: false } : { latest, available: true }
        case 'download_ccg_update':
        case 'install_ccg_update':
          test.calls.push([command, args.expectedVersion])
          if (command === 'download_ccg_update' && test.holdDownload) {
            test.progress = (data) => args.progress.onmessage(data)
            await new Promise((resolve) => (test.finishDownload = resolve))
          }
          return { latest, available: command === 'download_ccg_update' }
        case 'restart_ccg':
          test.calls.push([command, args.expectedVersion])
          test.restart = args
      }
    },
  }
}

const server = await createServer({
  cacheDir: '.qa/app-update-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1020, height: 760 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  await page.route('**/*', (route) =>
    route.request().url().startsWith(base) ? route.continue() : route.abort(),
  )
  await page.clock.install({ time: new Date(2026, 0, 1, 2) })
  await page.addInitScript(desktop, { version, latest })
  const editor = page.locator('.composer textarea')
  const action = page.locator('.ccg-update')
  const auto = page.locator('.ccg-auto [role="switch"]')
  const offer = action.filter({ hasText: 'Update to ' + latest })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const calls = () => page.evaluate(() => window.fixture.calls)
  const checks = async (count) => {
    assert.deepEqual(await calls(), Array(count).fill(check))
    assert.deepEqual(
      await page.evaluate(() => window.fixture.cliCalls),
      Array(count).fill('check_cli_update'),
    )
  }
  const open = async () => {
    await editor.waitFor()
    await page.keyboard.press('Control+,')
    await action.waitFor()
  }
  const reset = async (scenario = 'available') => {
    await page.evaluate((scenario) => {
      localStorage.clear()
      sessionStorage.removeItem('relaunch')
      sessionStorage.removeItem('recoveryKey')
      sessionStorage.setItem('scenario', scenario)
    }, scenario)
    await page.reload()
    await editor.waitFor()
  }
  const restarted = () => page.waitForFunction(() => window.fixture.calls.at(-1)?.[0] === 'restart_ccg')
  const snapshot = async (name) => {
    const dialog = page.getByRole('dialog')
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    if (!process.env.CCG_SCREENSHOTS) return
    await dialog.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)))
    await page.screenshot({ path: process.env.CCG_SCREENSHOTS + '/' + name + '.png' })
  }
  const checkUpdateRow = async (role, name) => {
    const row = page.locator('.settings-row.ccg')
    const detail = row.getByRole(role)
    await detail.waitFor()
    assert.equal(await action.getAttribute('aria-describedby'), await detail.getAttribute('id'))
    const layout = await row.evaluate(async (el) => {
      await document.fonts.ready
      const rect = (selector) => el.querySelector(selector).getBoundingClientRect()
      const title = rect('.ccg-name')
      const note = rect('.settings-note')
      const button = rect('.ccg-update')
      return {
        gap: note.top - title.bottom,
        inset: note.left - title.left,
        center: (title.top + note.bottom - button.top - button.bottom) / 2,
        space: button.left - note.right,
        clipped: [el, ...el.querySelectorAll('*')].some(
          (node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1,
        ),
      }
    })
    assert.ok(Math.abs(layout.gap - 3) < 1, name + ' description spacing')
    assert.ok(Math.abs(layout.inset) < 1 && Math.abs(layout.center) < 1, name + ' alignment')
    assert.ok(layout.space >= 8 && !layout.clipped, name + ' overflow')
    if (process.env.CCG_SCREENSHOTS)
      await row.locator('..').screenshot({
        path: process.env.CCG_SCREENSHOTS + '/' + name + '.png',
        animations: 'disabled',
      })
  }

  // The first foreground visit probes both products without installing.
  // Opening General during that probe must not start a second request.
  // Only the first navigation includes Vite's cold module compilation.
  await page.goto(base, { timeout: 60000 })
  await editor.waitFor()
  await page.waitForFunction(() => !!window.fixture.release)
  await page.waitForFunction(() => window.fixture.cliCalls.length > 0)
  await checks(1)
  await open()
  assert.equal((await page.locator('.ccg-version').innerText()).trim(), 'v' + version)
  assert.equal(await auto.getAttribute('aria-checked'), 'false')
  await page.keyboard.press('Escape')
  await action.waitFor({ state: 'detached' })
  await open()
  assert.deepEqual(await calls(), [check])
  // Opting out mid-check must prevent the automatic download.
  await auto.click()
  await auto.click()
  await page.evaluate(() => window.fixture.release())
  await offer.waitFor()
  assert.equal(await page.locator('.ccg-name .unread-dot').count(), 1)
  assert.equal(await page.locator('.kernel-name .unread-dot').count(), 0)
  assert.equal(await page.locator('[data-page="general"] .unread-dot').count(), 1)
  assert.deepEqual(await calls(), [check])
  await page.reload()
  await open()
  assert.equal(await auto.getAttribute('aria-checked'), 'false')
  await offer.waitFor()
  await checks(0)
  assert.equal(await page.locator('.ccg button').count(), 1)

  // A single progress channel follows the download across settings remounts.
  await page.evaluate(() => (window.fixture.holdDownload = true))
  await offer.click()
  await page.waitForFunction(() => !!window.fixture.progress)
  const meter = action.getByRole('progressbar')
  const report = (data) => page.evaluate((message) => window.fixture.progress(message), data)
  await report({ stage: 'downloading', received: 4_000_000, total: 10_000_000 })
  await meter.filter({ hasText: '40%' }).waitFor()
  assert.equal(await meter.getAttribute('aria-valuenow'), '40')
  assert.equal(await meter.getAttribute('title'), '4.0 / 10.0 MB')
  await page.keyboard.press('Escape')
  await action.waitFor({ state: 'detached' })
  await report({ stage: 'downloading', received: 9_999_999, total: 10_000_000 })
  await open()
  await meter.filter({ hasText: '99%' }).waitFor()
  assert.ok(await action.isDisabled())
  if (process.env.CCG_SCREENSHOTS)
    await page.locator('.ccg').screenshot({ path: process.env.CCG_SCREENSHOTS + '/download.png' })
  await report({ stage: 'downloading', received: 10_000_000, total: 10_000_000 })
  await meter.filter({ hasText: 'Download 100%' }).waitFor()
  assert.ok(await meter.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await report({ stage: 'verifying' })
  await meter.filter({ hasText: 'Verifying' }).waitFor()
  assert.equal(await meter.getAttribute('aria-valuenow'), null)
  await page.evaluate(() => window.fixture.finishDownload())
  await restarted()
  assert.deepEqual(await calls(), [download, install, restart])

  // Successful checks are cached across Settings and General remounts for ten minutes.
  await reset('current')
  await open()
  const expectCurrent = async () => {
    await action.filter({ hasText: 'Up to date' }).waitFor()
    await page.locator('.kernel-update').filter({ hasText: 'Up to date' }).waitFor()
  }
  await expectCurrent()
  assert.equal(await page.locator('.settings .unread-dot').count(), 0)
  await checks(1)
  await page.keyboard.press('Escape')
  await action.waitFor({ state: 'detached' })
  await page.clock.fastForward(9 * minute)
  await open()
  await expectCurrent()
  await checks(1)

  // Both products share one clickable status. Pointer and keyboard checks bypass the cache.
  const fullSize = page.viewportSize()
  await page.setViewportSize({ width: 440, height: 650 })
  await page.emulateMedia({ colorScheme: 'dark' })
  for (const row of ['.ccg', '.kernel']) {
    const current = page.locator(row + ' button').filter({ hasText: 'Up to date' })
    await current.waitFor()
    assert.equal(await page.locator(row + ' button').count(), 1)
    const icon = current.locator('.status-icon svg')
    const opacity = () =>
      icon.evaluateAll(async (icons) => {
        await Promise.all(icons.flatMap((el) => el.getAnimations().map((a) => a.finished)))
        return icons.map((el) => getComputedStyle(el).opacity)
      })
    assert.ok(await current.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await page.mouse.move(1, 1)
    await auto.focus()
    assert.deepEqual(await opacity(), ['1', '0'])
    if (row === '.ccg') await current.hover()
    else await page.keyboard.press('Tab')
    assert.deepEqual(await opacity(), ['0', '1'])
    if (row === '.ccg') await current.click()
    else await page.keyboard.press('Enter')
    await current.waitFor()
  }
  await checks(2)
  await page.setViewportSize(fullSize)
  await page.emulateMedia({ colorScheme: 'light' })
  const revisitGeneral = async (minutes) => {
    await page.locator('[data-page="about"]').click()
    await action.waitFor({ state: 'detached' })
    await page.clock.fastForward(minutes * minute)
    await checks(2)
    await page.locator('[data-page="general"]').click()
  }
  await page.evaluate(() => {
    window.fixture.current = false
    window.fixture.cliLatest = '1.2.4'
  })
  await revisitGeneral(9)
  await expectCurrent()
  await checks(2)
  await revisitGeneral(1)
  await offer.waitFor()
  await page.locator('.kernel-update').filter({ hasText: '1.2.4' }).waitFor()
  assert.equal(await page.locator('.kernel-name .unread-dot').count(), 1)
  assert.equal(await page.locator('.ccg-name .unread-dot').count(), 1)
  await checks(3)

  // Keep an offer visible across a long same-day tray stay and a full
  // restart. The first foreground event on the next local date rechecks it.
  await page.keyboard.press('Escape')
  await action.waitFor({ state: 'detached' })
  await page.evaluate(() => window.fixture.focus(false))
  await page.clock.fastForward(13 * hour)
  await page.evaluate(() => window.fixture.focus(true))
  await checks(3)
  await page.evaluate(() => localStorage.setItem('cf:historyVisible', '1'))
  await page.reload()
  await editor.waitFor()
  await page.locator('.settings-link .unread-dot').waitFor()
  await checks(0)
  await page.evaluate(() => {
    window.fixture.current = true
    window.fixture.focus(false)
  })
  await page.clock.fastForward(12 * hour)
  await checks(0)
  await page.evaluate(() => window.fixture.focus(true))
  await page.waitForFunction(() => window.fixture.cliCalls.length === 1)
  await checks(1)
  await page.locator('.settings-link .unread-dot').waitFor({ state: 'detached' })

  // An outage must not appear as an update or cause repeated probes on
  // every focus event. A deliberate Settings visit may retry immediately.
  await reset('offline')
  await page.waitForFunction(() => window.fixture.cliCalls.length === 1)
  await page.evaluate(() => window.fixture.focus(false))
  await page.evaluate(() => window.fixture.focus(true))
  await checks(1)
  assert.equal(await page.locator('.settings-link .unread-dot, .toast:visible').count(), 0)
  await page.evaluate(() => {
    window.fixture.offline = false
    window.fixture.current = true
    window.fixture.cliLatest = '1.2.4'
  })
  await open()
  await page.locator('.kernel-name .unread-dot').waitFor()
  assert.equal(await page.locator('.ccg-name .unread-dot').count(), 0)
  assert.equal(await page.locator('[data-page="general"] .unread-dot').count(), 1)
  await checks(2)

  // Preserve a fresh result across restarts, then perform one automatic update while idle.
  await reset('current')
  await open()
  await action.filter({ hasText: 'Up to date' }).waitFor()
  await auto.click()
  await page.reload()
  await editor.waitFor()
  await page.clock.fastForward(12 * hour - minute)
  assert.deepEqual(await calls(), [])
  await page.clock.fastForward(2 * minute)
  await page.waitForFunction(() => window.fixture.calls.length === 2)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await page.clock.fastForward(5 * minute)
  await restarted()
  assert.deepEqual(await calls(), [check, download, install, restart])
  assert.equal(await page.evaluate(() => window.fixture.restart.cwd), 'D:\\Mock\\Project')

  // Focus changes alone must not rewrite the taskbar title while a turn is running.
  await reset()
  await editor.fill('Title test')
  await editor.press('Enter')
  await page.waitForFunction(() => !!window.fixture.finish)
  const titles = () => page.evaluate(() => window.fixture.titles)
  const focus = (value) => page.evaluate((focused) => window.fixture.focus(focused), value)
  const normal = await titles()
  assert.equal(normal.at(-1), await page.locator('header .caption').innerText())
  await focus(false)
  await focus(true)
  await focus(false)
  assert.deepEqual(await titles(), normal)
  await page.evaluate(() => window.fixture.finish())
  const finished = '✅ Title test'
  await page.waitForFunction((title) => window.fixture.titles.at(-1) === title, finished)
  const preview = (value) =>
    page.evaluate(async (enabled) => {
      const { notificationPreview } = await import('/src/lib/appPreferences.svelte.ts')
      notificationPreview.value = enabled
    }, value)
  await preview(false)
  await page.waitForFunction(() => window.fixture.titles.at(-1) === '✅ 1')
  await preview(true)
  await page.waitForFunction((title) => window.fixture.titles.at(-1) === title, finished)
  await focus(true)
  assert.deepEqual(await titles(), [...normal, finished, '✅ 1', finished, normal.at(-1)])

  // The title follows the first remaining request, independently of toast delivery.
  await reset()
  await editor.fill('Action test')
  await editor.press('Enter')
  await page.waitForFunction(() => !!window.fixture.receive)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    ui.app.setNotifications(false)
  })
  await focus(false)
  const receive = (message) => page.evaluate((event) => window.fixture.receive(event), message)
  const expectTitle = (title) =>
    page.waitForFunction((value) => window.fixture.titles.at(-1) === value, title)
  const request = (tool, input) =>
    receive({
      type: 'control_request',
      request_id: tool,
      request: { subtype: 'can_use_tool', tool_name: tool, tool_use_id: tool, input },
    })
  await request('AskUserQuestion', { questions: [{ question: 'Choose', options: [{ label: 'A' }] }] })
  await expectTitle('❓ Action test')
  await preview(false)
  await expectTitle('❗ 1')
  await preview(true)
  await expectTitle('❓ Action test')
  await request('Write', { file_path: 'private.txt', content: 'private' })
  await receive({ type: 'control_cancel_request', request_id: 'AskUserQuestion' })
  await expectTitle('❗ Action test')
  await receive({ type: 'control_cancel_request', request_id: 'Write' })
  await expectTitle('Action test')
  await receive({ type: 'result', subtype: 'error_during_execution', is_error: true })
  await expectTitle('❌ Action test')
  await focus(true)
  await expectTitle('Action test')
  console.log('Taskbar title marks, queued requests, private counts and focus restoration passed')

  // A real submitted turn remains active in the parked chat while the new chat is idle.
  await reset()
  await editor.fill('Long-running task')
  await editor.press('Enter')
  await page.waitForFunction(() => !!window.fixture.finish)
  await page.keyboard.press('Control+n')
  await page.waitForFunction(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    return !ui.app.busy && ui.tabs[1]?.busy
  })
  await open()
  await auto.click()
  await action.filter({ hasText: 'Update now' }).waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(await button('Update when idle').count(), 0)
  for (const width of [1280, 800, 440, 390]) {
    await page.setViewportSize({ width, height: 760 })
    await checkUpdateRow('status', 'ccg-ready-' + width)
  }
  await page.setViewportSize(fullSize)
  await button('Back to app').click()
  await action.waitFor({ state: 'detached' })
  await page.clock.fastForward(6 * minute)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.deepEqual(await calls(), [check, download])
  await page.evaluate(() => window.fixture.finish())
  await page.clock.fastForward(4 * minute)
  await editor.fill('Unsent draft')
  await page.clock.fastForward(6 * minute)
  assert.deepEqual(await calls(), [check, download])
  await editor.fill('')
  await page.clock.fastForward(4 * minute)
  await page.keyboard.press('Shift')
  await page.clock.fastForward(4 * minute)
  assert.deepEqual(await calls(), [check, download])
  await page.clock.fastForward(minute + 1000)
  await restarted()
  assert.deepEqual(await calls(), [check, download, install, restart])

  // A draft alone also protects the session. The explicit immediate choice can proceed.
  await reset()
  await editor.fill('Draft')
  await open()
  await offer.waitFor()
  assert.deepEqual(await calls(), [check])
  // Dismissing the warning isn't consent to an idle restart.
  await offer.click()
  await button('Update when idle').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await button('Back to app').click()
  await action.waitFor({ state: 'detached' })
  await editor.fill('')
  await page.clock.fastForward(6 * minute)
  assert.deepEqual(await calls(), [check, download])
  await editor.fill('Draft')
  await open()
  await offer.waitFor()
  await page.setViewportSize({ width: 440, height: 650 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(async () => (await import('/src/lib/session.svelte.ts')).ui.app.setLang('zh'))
  await action.click()
  await button('闲时更新').waitFor()
  await snapshot('app-update-dialog-zh')
  assert.deepEqual(await calls(), [check, download, download])
  await button('现在更新').click()
  await restarted()
  assert.deepEqual(await calls(), [check, download, download, install, restart])

  // Reboot the WebView with the updater's actual handoff. The fixture keeps
  // the same UI bundle, so translate only the target build number for reload.
  await reset()
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const rows = []
    const transcripts = {}
    for (const title of ['Parked', 'Just finished', 'Foreground']) {
      const id = crypto.randomUUID()
      const cwd = 'D:\\Mock\\' + title
      await ui.app.enter(cwd)
      ui.app.draft.text = title
      await ui.app.submit()
      fixture.receive({ type: 'system', subtype: 'init', session_id: id })
      rows.push({ id, cwd, title, updated: Date.now() })
      transcripts[id] = [fixture.sends.at(-1)]
      if (title === 'Just finished')
        transcripts[id].push({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'All done' }], stop_reason: 'end_turn' },
        })
      ui.app.draft.text = title + ' draft'
    }
    sessionStorage.setItem('relaunch', JSON.stringify({ rows, transcripts }))
  })
  await open()
  await offer.click()
  await button('Update now').click()
  await restarted()
  const ids = await page.evaluate(
    ({ version, latest }) => {
      const { cwd, sessionId: id, recoveryKey } = fixture.restart
      const relaunch = JSON.parse(sessionStorage.getItem('relaunch'))
      const raw = localStorage.getItem('cf:ccgUpdateRecovery')
      const record = JSON.parse(raw)
      if (
        !recoveryKey ||
        recoveryKey !== record.key ||
        record.target !== latest ||
        raw.includes('draft')
      )
        throw new Error('Invalid update handoff')
      record.target = version
      localStorage.setItem('cf:ccgUpdateRecovery', JSON.stringify(record))
      sessionStorage.setItem('recoveryKey', recoveryKey)
      relaunch.launch = { mode: 'resume', cwd, id }
      sessionStorage.setItem('relaunch', JSON.stringify(relaunch))
      return relaunch.rows.map((row) => row.id)
    },
    { version, latest },
  )
  await page.reload()
  await page.waitForFunction(() => window.fixture.sends.length === 2)
  const resumed = await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    return {
      tabs: ui.tabs.map((tab) => [tab.id, tab.busy, tab.draft.text]),
      sends: fixture.sends.map((m) => [m.session_id, m.isSynthetic, m.shouldQuery]),
      starts: fixture.starts.map((s) => s.resume),
      staged: localStorage.getItem('cf:ccgUpdateRecovery'),
    }
  })
  assert.deepEqual(resumed.tabs, [
    [ids[2], true, 'Foreground draft'],
    [ids[0], true, 'Parked draft'],
  ])
  assert.deepEqual(resumed.starts, [ids[2], ids[0]])
  assert.deepEqual(resumed.sends, [
    [ids[2], true, true],
    [ids[0], true, true],
  ])
  assert.equal(resumed.staged, null)
  await page.reload()
  await editor.waitFor()
  assert.equal(await page.evaluate(() => fixture.sends.length), 0)
  console.log('Update resumes only unfinished turns, once, without submitting drafts or changing focus')

  // Approval and tool execution are separate barriers. The update must
  // neither answer a permission prompt nor kill/replay an in-flight tool.
  await reset()
  await editor.fill('Pending tool')
  await editor.press('Enter')
  await page.waitForFunction(() => !!window.fixture.receive)
  await receive({ type: 'system', subtype: 'init', session_id: 'abcde000-0000-0000-0000-000000000001' })
  await open()
  await receive({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'Read', name: 'Read', input: {} }] },
  })
  await request('Read', { file_path: 'report.txt' })
  await offer.click()
  await button('Update after tasks').click()
  await action.filter({ hasText: 'Cancel' }).waitFor()
  assert.deepEqual(await calls(), [check, download])
  await receive({ type: 'control_cancel_request', request_id: 'Read' })
  await page.clock.fastForward(1000)
  assert.deepEqual(await calls(), [check, download])
  await receive({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'Read', content: 'OK' }] },
  })
  await restarted()
  assert.deepEqual(await calls(), [check, download, install, restart])
  assert.ok(await page.evaluate(() => fixture.restart.recoveryKey))
  console.log('Update waits for approval and tool completion before handing off the active turn')

  await reset('offline')
  await open()
  await checkUpdateRow('alert', 'ccg-offline')
  // An update in the tray leaves the reading position untouched until foregrounded.
  const versions = [
    ...readFileSync('docs/CHANGELOG.en.md', 'utf8').matchAll(/^## (\d+\.\d+\.\d+) /gm),
  ].map((match) => match[1])
  const since = versions[3]
  assert.equal(versions[0], version)
  await page.evaluate((previous) => sessionStorage.setItem('previous', previous), since)
  await reset('tray')
  await page.waitForFunction(
    (previous) => localStorage.getItem('cf:ccgChangelogVersion') === previous,
    since,
  )
  const notes = page.locator('dialog.reading[open]')
  assert.equal(await notes.count(), 0)
  await focus(true)
  await notes.locator('.release').first().waitFor()
  assert.deepEqual(
    await notes.locator('.version').allTextContents(),
    versions.slice(0, 3).map((v) => 'v' + v),
  )
  assert.equal(await notes.locator('.release[aria-expanded=true]').count(), 1)
  assert.equal(await notes.locator('.release').first().getAttribute('aria-expanded'), 'true')
  await notes.locator('.release').nth(1).click()
  assert.equal(await notes.locator('.notes').count(), 2)
  await page.keyboard.press('Escape')
  await notes.waitFor({ state: 'detached' })
  await page.reload()
  await editor.waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('cf:ccgChangelogVersion')), version)
  assert.equal(await notes.count(), 0)
  console.log('Post-update notes, skipped releases, tray deferral and once-only display passed')
  assert.deepEqual(errors, [])
  console.log(
    'Daily CCG and CLI checks, update dots, offline retry, 10-minute cache, manual refresh, taskbar title, opt-out, 12-hour schedule, idle restart, parked task, drafts and immediate update passed',
  )
} finally {
  await browser?.close()
  await server.close()
}
