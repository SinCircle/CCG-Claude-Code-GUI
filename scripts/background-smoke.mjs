// Windows: node scripts/background-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { desktopSmoke } from './desktop-smoke.mjs'

const exe = resolve(process.argv[2] || 'src-tauri/target/release/ccg.exe')

await desktopSmoke(async ({ page, screenshot, cwd, profile, env }) => {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  assert.equal(env.CCG_TEST_DISABLE_NOTIFICATIONS, '1')
  const input = page.locator('.composer textarea')
  const caption = page.locator('header .caption')
  const close = page.locator('header .sys .close')
  const history = page.locator('.history')
  const dots = history.locator('.session .unread-dot')
  const running = '1 个会话运行中'
  const complete = '1 个会话已完成'
  const approval = '1 个会话需要操作'
  const start = await page.evaluate(() => performance.timeOrigin)
  const native = (key) =>
    page.evaluate(
      (name) => window.__TAURI_INTERNALS__.invoke('plugin:window|' + name, { label: 'main' }),
      key,
    )

  const foreground = () => page.evaluate(() => window.__TAURI_INTERNALS__.invoke('window_in_foreground'))
  // Hidden WebView2 windows can suspend animation frames. Poll from Node and
  // verify the real native window rather than the DOM's CSS visibility.
  async function until(check, message, timeout = 10000) {
    const deadline = Date.now() + timeout
    do {
      assert.equal(page.isClosed(), false, 'The original window was destroyed')
      if (await check()) return
      await sleep(120)
    } while (Date.now() < deadline)
    throw Error(message + ' (window title: ' + (await native('title')) + ')')
  }
  async function checkCaption(title = '', project = cwd) {
    await caption.waitFor()
    assert.equal(await caption.innerText(), title || basename(project))
    assert.equal(await caption.getAttribute('title'), title || project)
    assert.equal(await page.locator('header .folder-tab, header .folder-tabs').count(), 0)
    assert.doesNotMatch(await page.locator('header').innerText(), /个会话(运行中|已完成|需要操作)/)
  }
  async function checkStatus(label, title) {
    await until(async () => (await native('title')) === label, 'Missing native status ' + label, 25000)
    await checkCaption(title)
  }
  async function checkRead(title) {
    await checkCaption(title)
    await dots.waitFor({ state: 'detached' })
    await until(
      async () => !/个会话(运行中|已完成|需要操作)/.test(await native('title')),
      'Stale native status',
    )
    assert.doesNotMatch(await native('title'), / — CCG$/)
  }
  // In the isolated profile the Rust commands emit these events instead of
  // showing real notifications. Keep listening across hide/show and relaunch.
  const trace = () => page.evaluate(() => window.ccgNotificationTrace)
  const transitions = []
  async function checkNotifications(count, unread) {
    if ((transitions.at(-1) ?? false) !== unread) transitions.push(unread)
    await until(async () => {
      const { notices, overlays } = await trace()
      return notices.length >= count && overlays.length >= transitions.length
    }, 'Missing notification or taskbar overlay transition #' + count)
    const { notices, overlays } = await trace()
    if (notices.length !== count) console.log('Notification trace', JSON.stringify(await trace()))
    assert.equal(notices.length, count, 'Unexpected or repeated notification')
    const keys = notices.map((notice) => notice.key)
    assert.ok(keys.every((key) => typeof key === 'string' && key.trim().length))
    assert.equal(new Set(keys).size, count, 'Each of these test chats should notify only once')
    assert.deepEqual(overlays, transitions, 'Taskbar dot should track unread changes only')
  }
  async function focusWindow() {
    await page.bringToFront()
    await native('set_focus')
    await input.focus()
    await until(foreground, 'Native window did not receive focus')
  }
  async function background(prompt) {
    await page.locator('.bar .model .effort').waitFor({ timeout: 20000 })
    await input.fill(prompt)
    await input.press('Enter')
    await page.locator('.thread .prompt').filter({ hasText: prompt }).waitFor()
    await page.keyboard.press('Control+n')
    await page.locator('.center').waitFor()
    if (!(await history.isVisible())) await page.locator('header .history-button').click()
    // Keep following this exact conversation if its title changes after the reply.
    const pending = history.locator(
      '.session .main:not([data-session-id^="draft:"]):has(.state.running, .state.attention)',
    )
    await pending.waitFor()
    const id = await pending.getAttribute('data-session-id')
    assert.ok(id)
    return history.locator('.session:has(.main[data-session-id=' + JSON.stringify(id) + '])')
  }
  async function relaunch(...args) {
    const second = spawn(exe, args, { cwd, env, windowsHide: true, stdio: 'ignore' })
    try {
      const [code] = await once(second, 'exit', { signal: AbortSignal.timeout(10000) })
      assert.equal(code, 0, 'Second launch should route to the original window')
    } finally {
      if (second.exitCode === null && second.signalCode === null) second.kill()
    }
    await until(() => native('is_visible'), 'The existing window was not restored')
    assert.equal(await page.evaluate(() => performance.timeOrigin), start)
    assert.equal(await native('is_minimized'), false)
    assert.deepEqual(
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|get_all_windows')),
      ['main'],
    )
  }

  await input.waitFor()
  await page.keyboard.press('Control+,')
  await page.getByText('简体中文', { exact: true }).click()
  await page.keyboard.press('Escape')
  await checkRead()
  await page.evaluate(async () => {
    const tauri = window.__TAURI_INTERNALS__
    const trace = (window.ccgNotificationTrace = { notices: [], overlays: [] })
    function listen(event, receive) {
      return tauri.invoke('plugin:event|listen', {
        event,
        target: { kind: 'Any' },
        handler: tauri.transformCallback(({ payload }) => receive(payload)),
      })
    }
    await listen('ccg-notification-test', async (key) => {
      trace.notices.push({ key, focused: await tauri.invoke('window_in_foreground') })
    })
    await listen('ccg-overlay-test', (unread) => {
      // Explorer may request that the same icon be applied again on restore.
      if ((trace.overlays.at(-1) ?? false) !== unread) trace.overlays.push(unread)
    })
  })

  const slowTitle = '整理一下本次改动的交互细节。'
  const slow = await background(slowTitle)
  await checkStatus(running)
  const spin = slow.locator('.state .run-icon .spin')
  await spin.waitFor()
  assert.equal(await spin.evaluate((el) => getComputedStyle(el).animationDuration), '1.8s')
  const stateX = (row) => row.locator('.state').evaluate((el) => el.getBoundingClientRect().right)
  const right = await stateX(slow)
  assert.doesNotMatch(await slow.innerText(), /进行中|Active/)
  assert.equal(await dots.count(), 0, 'Running alone should not mark a session unread')
  await checkNotifications(0, false)
  await page.mouse.move(2, 2)
  await screenshot('background-running')
  await close.click()
  await until(async () => !(await native('is_visible')), 'X did not hide the main window')
  await until(
    async () => (await native('title')).includes(complete),
    'Task did not finish while hidden',
    30000,
  )
  await checkNotifications(1, true)
  assert.equal(await native('is_visible'), false, 'Completion should not pop open the window')
  await relaunch()
  await checkStatus(complete)
  assert.equal(await slow.locator('.run-icon').count(), 0)
  await slow.locator('.state.done .unread-dot').waitFor()
  assert.equal(await stateX(slow), right)
  assert.equal((await slow.locator('.state').innerText()).trim(), '')
  assert.equal((await trace()).notices[0].focused, false)
  assert.equal(await dots.count(), 1)
  await screenshot('background-complete')
  await checkNotifications(1, true)
  await slow.locator('.main').click()
  await page.locator('.thread').getByText('这次改动保留了阅读位置，也让工具列表可以按需展开。').waitFor()
  await slow.locator('.main[aria-current="page"]').waitFor()
  await checkRead(slowTitle)
  await checkNotifications(1, false)

  // The app has focus, but the user is now in a different conversation.
  // A window-level focus check must not suppress the parked chat's notice.
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  const parkedTitle = 'CCG_PARKED_TEST 可以再检查一下滚动条的边缘吗？'
  const parked = await background(parkedTitle)
  await checkStatus(running)
  await checkNotifications(1, false)
  await focusWindow()
  writeFileSync(join(cwd, 'parked-chat-ready'), '')
  await checkStatus(complete)
  await parked.locator('.unread-dot').waitFor()
  assert.equal(await dots.count(), 1)
  await checkNotifications(2, true)
  assert.ok((await trace()).notices[1].focused, 'Parked chat should notify in a focused window')
  await parked.locator('.main').click()
  await parked.locator('.main[aria-current="page"]').waitFor()
  await page.locator('.thread').getByText('主任务已完成，测试记录已经整理好了。').waitFor()
  await checkRead(parkedTitle)
  await checkNotifications(2, false)

  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  const waitingTitle = 'CCG_TEST 请创建一个示例文件。'
  const waiting = await background(waitingTitle)
  await checkStatus(approval)
  await waiting.locator('.state.attention svg').waitFor()
  assert.equal(await stateX(waiting), right)
  assert.equal((await waiting.locator('.state').innerText()).trim(), '')
  assert.equal(await dots.count(), 0, 'Do not duplicate an action icon with a second dot')
  await screenshot('background-approval')
  await checkNotifications(3, true)
  await focusWindow()
  await waiting.locator('.main').click()
  await waiting.locator('.main[aria-current="page"]').waitFor()
  await checkCaption(waitingTitle)
  await dots.waitFor({ state: 'detached' })
  await checkNotifications(3, false)
  assert.equal(await foreground(), true, 'Expected a focused chat before approving')
  await page.getByRole('button', { name: '允许一次', exact: true }).click()
  await page.getByText('Which language?').first().waitFor()
  await page.locator('.dock .question .option').first().click()
  await page.getByRole('button', { name: '提交', exact: true }).click()
  await page
    .locator('.thread')
    .getByText(/Local test passed/)
    .waitFor()
  await checkRead(waitingTitle)
  // The follow-up question and final response were seen in the active chat.
  await checkNotifications(3, false)
  assert.equal(await page.locator('.toast').count(), 0)

  // The visible chat is not in focus while its window is minimized.
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 20000 })
  const minimizedTitle = 'CCG_SLOW_TEST 最小化时应当提醒。'
  await input.fill(minimizedTitle)
  await input.press('Enter')
  await checkStatus(running, minimizedTitle)
  await native('minimize')
  await until(() => native('is_minimized'), 'Window was not minimized')
  assert.equal(await foreground(), false)
  await until(
    async () => (await native('title')) === complete,
    'Missing completion while minimized',
    25000,
  )
  await checkNotifications(4, true)
  assert.equal((await trace()).notices[3].focused, false)
  await native('unminimize')
  await focusWindow()
  await checkRead(minimizedTitle)
  await checkNotifications(4, false)
  // Distinguish similarly named projects by their full composer paths.
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  if (await history.isVisible()) await page.locator('header .history-button').click()
  const nested = mkdtempSync(join(cwd, 'demo-project '))
  const firstDraft = '保留原项目中的草稿。'
  const otherDraft = '整理第二个项目的资料。'
  async function checkFolder(path, draft) {
    await page.locator('.composer .project[title=' + JSON.stringify(path) + ']').waitFor()
    await checkCaption('', path)
    assert.equal(await input.inputValue(), draft)
  }
  await input.fill(firstDraft)
  await relaunch('--cwd', nested)
  await checkFolder(nested, '')
  await input.fill(otherDraft)
  await page.keyboard.press('Control+Tab')
  await checkFolder(cwd, firstDraft)
  await page.mouse.move(2, 2)
  await screenshot('background-folders')
  await relaunch('--cwd', nested)
  await checkFolder(nested, otherDraft)
  await relaunch('--cwd', cwd)
  await checkFolder(cwd, firstDraft)
  // Keep the test shell alive like an interactive terminal. Otherwise it may exit
  // before the GUI can identify its parent and distinguish it from a double-click.
  const shell = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '& $env:CCG_SMOKE_APP | Out-Null'],
    {
      cwd: nested,
      env: { ...env, CCG_SMOKE_APP: exe },
      windowsHide: true,
      stdio: 'ignore',
    },
  )
  assert.equal((await once(shell, 'exit', { signal: AbortSignal.timeout(10000) }))[0], 0)
  await checkFolder(nested, otherDraft)
  assert.equal(await page.evaluate(() => performance.timeOrigin), start)
  await page.setViewportSize({ width: 500, height: 640 })
  await checkFolder(nested, otherDraft)
  assert.ok(await caption.evaluate((el) => el.clientWidth > 0 && el.scrollLeft === 0))
  assert.ok(await page.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await checkNotifications(4, false)
  console.log('Notification delivery and taskbar transitions:', (await trace()).overlays)
})
