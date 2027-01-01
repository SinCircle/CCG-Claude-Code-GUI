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
  const complete = (name) => '✅ ' + name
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
  async function checkStatus(label = '', title = '') {
    await until(
      async () => {
        const expected = !label || (await foreground()) ? title || basename(cwd) : label
        return (await native('title')) === expected
      },
      'Unexpected native title for ' + label,
      25000,
    )
    await checkCaption(title)
  }
  async function checkRead(title) {
    await checkCaption(title)
    await dots.waitFor({ state: 'detached' })
    await until(async () => (await native('title')) === (title || basename(cwd)), 'Stale native status')
    assert.doesNotMatch(await native('title'), / — CCG$/)
  }
  // In the isolated profile the Rust commands emit these events instead of
  // showing real notifications. Keep listening across hide/show and relaunch.
  const trace = () => page.evaluate(() => window.ccgNotificationTrace)
  const transitions = []
  const readKeys = []
  async function checkNotifications(count, unread, readKey) {
    if ((transitions.at(-1) ?? false) !== unread) transitions.push(unread)
    if (readKey !== undefined) readKeys.push(readKey)
    await until(async () => {
      const { notices, overlays, cleared } = await trace()
      return (
        notices.length >= count &&
        overlays.length >= transitions.length &&
        cleared.length >= readKeys.length
      )
    }, 'Missing notification, dismissal or taskbar transition #' + count)
    const { notices, overlays, cleared } = await trace()
    if (notices.length !== count) console.log('Notification trace', JSON.stringify(await trace()))
    assert.equal(notices.length, count, 'Unexpected or repeated notification')
    const keys = notices.map((notice) => notice.key)
    assert.ok(keys.every((key) => typeof key === 'string' && key.trim().length))
    assert.equal(new Set(keys).size, count, 'Each of these test chats should notify only once')
    assert.deepEqual(overlays, transitions, 'Taskbar dot should track unread changes only')
    assert.deepEqual(cleared, readKeys, 'Only dismiss the notification of the chat being read')
    return notices.at(-1)
  }
  function checkNotice(notice, title, sessionTitle, focused) {
    assert.equal(notice.title, title + ' · ' + sessionTitle)
    assert.equal(notice.icon, title === '需要授权' ? 'write' : 'done')
    if (title === '需要授权') {
      assert.match(notice.body, /Write .*sample-[a-z0-9-]+.ts/i)
      assert.doesNotMatch(notice.body, /[\/]/)
    } else {
      assert.equal(
        notice.body,
        sessionTitle.startsWith('CCG_')
          ? '主任务已完成，测试记录已经整理好了。'
          : '这次改动保留了阅读位置，也让工具列表可以按需展开。',
      )
    }
    assert.equal(notice.focused, focused, 'Unexpected focus at notification delivery')
    return notice.key
  }
  async function openNotification(key, row) {
    // Only replay keys captured by this isolated process's mock delivery hook.
    assert.ok((await trace()).notices.some((notice) => notice.key === key))
    await page.evaluate(
      (payload) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
          event: 'notification-open',
          payload,
        }),
      key,
    )
    await row.locator('.main[aria-current="page"]').waitFor()
    await row.locator('.unread-dot').waitFor({ state: 'detached' })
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
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  await page.keyboard.press('Control+,')
  await page.getByText('简体中文', { exact: true }).click()
  await page.keyboard.press('Escape')
  await checkRead()
  await page.evaluate(async () => {
    const tauri = window.__TAURI_INTERNALS__
    const trace = (window.ccgNotificationTrace = { notices: [], overlays: [], cleared: [] })
    function listen(event, receive) {
      return tauri.invoke('plugin:event|listen', {
        event,
        target: { kind: 'Any' },
        handler: tauri.transformCallback(({ payload }) => receive(payload)),
      })
    }
    await listen('ccg-notification-test', async ({ key, title, body, icon }) => {
      trace.notices.push({ key, title, body, icon, focused: await tauri.invoke('window_in_foreground') })
    })
    await listen('ccg-notification-cleared', (key) => trace.cleared.push(key))
    await listen('ccg-overlay-test', (unread) => {
      // Explorer may request that the same icon be applied again on restore.
      if ((trace.overlays.at(-1) ?? false) !== unread) trace.overlays.push(unread)
    })
  })

  const slowTitle = '整理一下本次改动的交互细节。'
  const slow = await background(slowTitle)
  await checkStatus()
  const spin = slow.locator('.state .run-icon .spin')
  await spin.waitFor()
  assert.equal(await spin.evaluate((el) => getComputedStyle(el).animationDuration), '1.8s')
  const stateX = (row) => row.locator('.state').evaluate((el) => el.getBoundingClientRect().right)
  await page.waitForFunction(() => document.querySelector('.history')?.getAnimations().length === 0)
  const right = await stateX(slow)
  assert.doesNotMatch(await slow.innerText(), /进行中|Active/)
  assert.equal(await dots.count(), 0, 'Running alone should not mark a session unread')
  await checkNotifications(0, false)
  await page.mouse.move(2, 2)
  await screenshot('background-running')
  await close.click()
  await until(async () => !(await native('is_visible')), 'X did not hide the main window')
  assert.equal(await native('title'), basename(cwd), 'Hiding a running task changed the title')
  await until(
    async () => (await native('title')) === complete(slowTitle),
    'Task did not finish while hidden',
    30000,
  )
  const slowKey = checkNotice(await checkNotifications(1, true), '已完成', slowTitle, false)
  assert.equal(await native('is_visible'), false, 'Completion should not pop open the window')
  await relaunch()
  await checkStatus(complete(slowTitle))
  assert.equal(await slow.locator('.run-icon').count(), 0)
  await slow.locator('.state.done .unread-dot').waitFor()
  assert.equal(await stateX(slow), right)
  assert.equal((await slow.locator('.state').innerText()).trim(), '')
  assert.equal(await dots.count(), 1)
  await screenshot('background-complete')
  await checkNotifications(1, true)
  await slow.locator('.main').click()
  await page.locator('.thread').getByText('这次改动保留了阅读位置，也让工具列表可以按需展开。').waitFor()
  await slow.locator('.main[aria-current="page"]').waitFor()
  await checkRead(slowTitle)
  await checkNotifications(1, false, slowKey)

  // The app has focus, but the user is now in a different conversation.
  // A window-level focus check must not suppress the parked chat's notice.
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  const parkedTitle = 'CCG_PARKED_TEST 可以再检查一下滚动条的边缘吗？'
  const parked = await background(parkedTitle)
  await checkStatus()
  await checkNotifications(1, false)
  // The folder replaces all hidden activity with a single, synchronized spinner.
  const folder = history.locator('.project .folder[title=' + JSON.stringify(cwd) + ']')
  const projectSpin = folder.locator('.state.running .spin')
  const create = folder.locator('..').locator('.create')
  const runningRight = await stateX(parked)
  assert.equal(await create.evaluate((el) => el.getBoundingClientRect().right), runningRight)
  assert.equal(await projectSpin.count(), 0)
  await folder.click()
  await parked.waitFor({ state: 'detached' })
  await projectSpin.waitFor()
  assert.equal(await stateX(folder), runningRight)
  assert.equal(await history.locator('.state.running').count(), 1)
  const checkProjectSlot = (showCreate) =>
    until(
      () =>
        projectSpin.evaluate((el, showCreate) => {
          const action = el.closest('.project').querySelector('.create')
          const state = el.closest('.state')
          const { x, y, width, height } = action.getBoundingClientRect()
          const target = document.elementFromPoint(x + width / 2, y + height / 2)
          return (
            el.getAnimations()[0]?.startTime === 0 &&
            getComputedStyle(state).opacity === (showCreate ? '0' : '1') &&
            getComputedStyle(action).opacity === (showCreate ? '1' : '0') &&
            action.querySelector('svg')?.checkVisibility({ opacityProperty: true }) === showCreate &&
            action.contains(target) === showCreate &&
            x + width === state.getBoundingClientRect().right
          )
        }, showCreate),
      showCreate ? 'Expected new chat in the status slot' : 'Expected the running spinner to return',
    )
  await folder.hover()
  await checkProjectSlot(true)
  await create.hover()
  await checkProjectSlot(true)
  await page.mouse.move(1, 1)
  await checkProjectSlot(false)
  await folder.focus()
  await page.keyboard.press('Tab')
  await checkProjectSlot(true)
  await page.keyboard.press('Shift+Tab')
  await checkProjectSlot(false)
  await focusWindow()
  writeFileSync(join(cwd, 'parked-chat-ready'), '')
  await checkStatus(complete(parkedTitle))
  await projectSpin.waitFor({ state: 'detached' })
  await folder.locator('.unread-dot').waitFor()
  assert.equal(await native('title'), basename(cwd))
  await folder.click()
  await parked.locator('.unread-dot').waitFor()
  assert.equal(await dots.count(), 1)
  const parkedKey = checkNotice(await checkNotifications(2, true), '已完成', parkedTitle, true)

  // Leave the completed chat unread while a second chat asks for approval.
  await focusWindow()
  const waitingTitle = 'CCG_TEST 请创建一个示例文件。'
  const waiting = await background(waitingTitle)
  await waiting.locator('.state.attention svg').waitFor()
  await checkStatus('❗ ' + waitingTitle.slice(0, 17) + '… · ✅ ' + parkedTitle.slice(0, 17) + '…')
  assert.equal(await stateX(waiting), right)
  assert.equal((await waiting.locator('.state').innerText()).trim(), '')
  assert.equal(await waiting.locator('.unread-dot').count(), 0, 'Do not duplicate the action icon')
  await parked.locator('.unread-dot').waitFor()
  await screenshot('background-approval')
  const waitingKey = checkNotice(await checkNotifications(3, true), '需要授权', waitingTitle, true)
  await focusWindow()
  await openNotification(waitingKey, waiting)
  await checkCaption(waitingTitle)
  await checkNotifications(3, true, waitingKey)
  await parked.locator('.state.done .unread-dot').waitFor()
  assert.equal(await foreground(), true, 'Expected a focused chat before approving')
  await page.getByRole('button', { name: '允许一次', exact: true }).click()
  await page.getByText('Which language?').first().waitFor()
  await page.locator('.dock .question .option').first().click()
  await page.getByRole('button', { name: '提交', exact: true }).click()
  await page
    .locator('.thread')
    .getByText(/Local test passed/)
    .waitFor()
  // The follow-up question and final response were seen in the active chat.
  await waiting.locator('.state').waitFor({ state: 'detached' })
  await checkCaption(waitingTitle)
  await checkNotifications(3, true)
  await parked.locator('.state.done .unread-dot').waitFor()
  await openNotification(parkedKey, parked)
  await page.locator('.thread').getByText('主任务已完成，测试记录已经整理好了。').waitFor()
  await checkRead(parkedTitle)
  await checkNotifications(3, false, parkedKey)
  assert.equal(await page.locator('.toast').count(), 0)

  // The visible chat is not in focus while its window is minimized.
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 20000 })
  const minimizedTitle = 'CCG_SLOW_TEST 最小化时应当提醒。'
  await input.fill(minimizedTitle)
  await input.press('Enter')
  const minimized = history
    .locator('.session .main[aria-current="page"]')
    .filter({ hasText: minimizedTitle })
  await minimized.locator('.state.running').waitFor()
  await checkStatus('', minimizedTitle)
  await native('minimize')
  await until(() => native('is_minimized'), 'Window was not minimized')
  assert.equal(await foreground(), false)
  assert.equal(await native('title'), minimizedTitle, 'Minimizing a running task changed the title')
  await until(
    async () => (await native('title')) === complete(minimizedTitle),
    'Missing completion while minimized',
    25000,
  )
  const minimizedKey = checkNotice(await checkNotifications(4, true), '已完成', minimizedTitle, false)
  await until(
    async () => (await minimized.locator('.state.done .unread-dot').count()) === 1,
    'The minimized conversation did not receive its unread dot',
  )
  await native('unminimize')
  await focusWindow()
  await checkRead(minimizedTitle)
  await checkNotifications(4, false, minimizedKey)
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
  assert.equal(await page.locator('dialog[open]').count(), 0)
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
