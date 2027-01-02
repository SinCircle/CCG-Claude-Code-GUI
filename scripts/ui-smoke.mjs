// Real WebView2, Claude CLI and a loopback model. This only runs on explicit request.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { existsSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { desktopSmoke } from './desktop-smoke.mjs'

await desktopSmoke(async ({ page, screenshot, cwd, profile, env }) => {
  const input = page.locator('.composer textarea')
  async function waitForMotion(locator) {
    await locator.waitFor()
    await locator.evaluate(async (el) => {
      await new Promise(requestAnimationFrame)
      const animations = el
        .getAnimations({ subtree: true })
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
      await Promise.allSettled(animations.map((a) => a.finished))
    })
  }
  // Check every painted frame, since the final position was already correct
  // when the composer used to jump on queue and approval changes.
  async function trackInputEdge() {
    const finish = await page.evaluateHandle(() => {
      let frame = 0
      let drift = 0
      const read = () =>
        document.querySelector('.dock .composer .box, .dock > section')?.getBoundingClientRect().bottom
      const start = read()
      if (start === undefined) throw new Error('Composer not mounted')
      function sample() {
        const pos = read()
        if (pos !== undefined) drift = Math.max(drift, Math.abs(pos - start))
        frame = requestAnimationFrame(sample)
      }
      sample()
      return () => {
        cancelAnimationFrame(frame)
        return drift
      }
    })
    return async () => {
      const delta = await finish.evaluate((stop) => stop())
      await finish.dispose()
      assert.ok(delta < 0.5, 'Lower edge moved by ' + delta + 'px')
    }
  }
  const summaries = page.locator('.thread .summary')
  const sideButton = page.locator('header .side-button')
  const closePanel = page.locator('header .side-button[aria-expanded=true]')
  const contextMenu = page.locator('.context-menu')
  const menuAction = (id) => contextMenu.locator('[data-action="' + id + '"]')
  const activity = page.locator('.surface .content > .activity-bar:last-child')
  const activityButton = (id) => activity.locator('[data-side="' + id + '"]')
  const activityGroup = activity.locator('.activity-details > .group')
  const toggleActivity = activity.locator('.categories > .fold-toggle')
  const activityHeader = () =>
    toggleActivity.evaluate((toggle) => {
      const { left, top, width, height } = toggle.getBoundingClientRect()
      const bar = toggle.closest('.activity-bar').getBoundingClientRect()
      return { text: toggle.innerText, x: left - bar.left, y: top - bar.top, width, height }
    })
  async function expandActivity(id, category, count = 1) {
    const entries = activityButton(id)
    await toggleActivity.waitFor()
    await waitForMotion(activity)
    assert.equal(await toggleActivity.getAttribute('aria-expanded'), 'false')
    assert.match(await toggleActivity.locator('.category').innerText(), category)
    assert.equal(await toggleActivity.locator('.count').innerText(), String(count))
    assert.equal(await activity.locator('.symbol, .entry, .detail, .task-metrics').count(), 0)
    const collapsed = await activityHeader()
    await toggleActivity.click()
    await page.mouse.move(2, 2)
    await entries.nth(count - 1).waitFor()
    await waitForMotion(activity)
    assert.equal(await toggleActivity.getAttribute('aria-expanded'), 'true')
    assert.deepEqual(await activityHeader(), collapsed, 'Expansion must preserve the summary row')
    assert.match(await toggleActivity.locator('.category').innerText(), category)
    assert.equal(await toggleActivity.locator('.count').innerText(), String(count))
    assert.equal(await toggleActivity.locator('.symbol').count(), 0)
    assert.equal(await activityGroup.locator('.symbol svg:visible').count(), 1)
    assert.equal(await activity.locator('[data-side]').count(), count)
    assert.equal(await entries.count(), count)
    return entries
  }
  async function expandTasks(count) {
    const tasks = await expandActivity('tasks', /任务|Tasks/, count)
    // Measure the text itself, including any offset from a separator or padding.
    const { toggle, symbol, details } = await activity.evaluate((bar) => {
      const toggle = bar.querySelector('.fold-toggle').getBoundingClientRect().toJSON()
      const symbol = bar.querySelector('.group .symbol').getBoundingClientRect().toJSON()
      const labels = bar.querySelectorAll('button[data-side="tasks"] .detail')
      const details = Array.from(labels, (el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getBoundingClientRect().toJSON()
      })
      return { toggle, symbol, details }
    })
    assert.ok(
      (await toggleActivity.getAttribute('aria-label'))?.trim() ||
        (await toggleActivity.getAttribute('title'))?.trim(),
      'The collapse button needs an accessible name',
    )
    assert.equal(
      await activityGroup.locator('.category:visible, .count:visible, .heading:visible').count(),
      0,
    )
    assert.equal(await activityGroup.count(), 1)
    assert.equal(details.length, count)
    const first = details[0]
    assert.ok(first.top >= toggle.bottom, 'Task details must sit below the summary')
    assert.ok(first.left >= symbol.right)
    assert.ok(
      Math.abs(first.top + first.height / 2 - symbol.top - symbol.height / 2) < 2,
      'First task and icon should align',
    )
    for (const row of details.slice(1)) {
      assert.ok(row.top > first.top)
      assert.ok(Math.abs(row.left - first.left) < first.height * 0.05, 'Task text should align')
    }
    return tasks
  }
  const history = page.locator('.history')
  const historyButton = page.locator('header .history-button')
  const search = history.locator('.searchbox input')
  const activeSession = history.locator('.session.active .main')
  const mode = page.locator('.bar .mode')
  const modelButton = page.locator('.bar .model')
  const dividers = page.locator('.thread .time-divider')
  async function waitForCli() {
    await page.locator('.composer .model[aria-busy="false"]').waitFor({ timeout: 20000 })
    await modelButton.filter({ hasText: 'Sonnet 5.5' }).waitFor({ timeout: 20000 })
    await modelButton.locator('.effort').waitFor()
  }
  async function closeHistory() {
    await page.keyboard.press('Control+h')
    await history.waitFor({ state: 'hidden' })
  }
  async function chooseSession(query) {
    await search.fill(query)
    await page.evaluate(() => {
      window.connectingNotices = []
      window.switchObserver = new MutationObserver(() => {
        const label = document.querySelector('.thread .status')?.textContent || ''
        if (/Connecting to Claude Code|正在连接 Claude Code/.test(label))
          window.connectingNotices.push(label)
      })
      window.switchObserver.observe(document.querySelector('main'), { subtree: true, childList: true })
    })
    await history.locator('.session .main').filter({ hasText: query }).click()
    await activeSession.filter({ hasText: query }).waitFor()
    await waitForCli()
    assert.deepEqual(
      await page.evaluate(() => {
        window.switchObserver.disconnect()
        return window.connectingNotices
      }),
      [],
    )
    assert.ok(await history.isVisible(), 'A desktop session switch should keep history open')
    await search.fill('')
    await activeSession.filter({ hasText: query }).waitFor()
    await input.waitFor()
  }
  await input.waitFor()
  await page.locator('.recent-item').first().waitFor()
  assert.equal(await page.locator('.recent-item').count(), 3)
  assert.equal(await page.locator('.center img').evaluate((el) => el.naturalWidth), 24)
  await waitForCli()
  assert.equal(await history.isVisible(), false)
  await modelButton
    .locator('.effort')
    .filter({ hasText: /高|High/ })
    .waitFor()
  assert.equal(await page.locator('.bar button.effort').count(), 0)
  assert.equal(await page.locator('dialog[open]').count(), 0)
  await page.mouse.move(2, 2)
  await screenshot('empty')
  const recent = page.locator('.recent-item').first()
  const iconColor = () =>
    recent
      .locator('svg')
      .first()
      .evaluate((el) => getComputedStyle(el).color)
  const color = await iconColor()
  await recent.hover()
  await sleep(200)
  assert.equal(await iconColor(), color)
  await page.mouse.move(2, 2)

  // Opening the sidebar must not switch views, replace the composer or lose a draft.
  async function relaunch(...args) {
    const second = spawn(process.argv[2] || 'src-tauri/target/release/ccg.exe', args, {
      env,
      windowsHide: true,
      stdio: 'ignore',
    })
    const exit = await Promise.race([
      new Promise((res) => second.on('exit', res)),
      sleep(4500).then(() => -1),
    ])
    if (exit === -1) second.kill()
    assert.equal(exit, 0, 'Repeated launch should route to the existing instance and exit')
  }
  const draft = '请帮我检查这份草稿，先不要发送。'
  await input.fill(draft)
  const composer = await input.elementHandle()
  await relaunch()
  assert.equal(await history.isVisible(), false)
  await relaunch('--global')
  await history.waitFor()
  assert.equal(await input.inputValue(), draft)
  await history.locator('.session .main').first().waitFor()
  assert.ok(await input.isVisible())
  assert.equal(await input.inputValue(), draft)
  await closeHistory()
  await page.keyboard.press('Control+k')
  await history.locator('.searchbox input:focus').waitFor()
  await search.fill('工具调用分组')
  await history.locator('.session .main').filter({ hasText: '工具调用分组' }).waitFor()
  await search.fill('')
  await historyButton.click()
  await history.waitFor({ state: 'hidden' })
  assert.ok(await composer.evaluate((el) => el.isConnected))
  assert.equal(await input.inputValue(), draft)
  await input.press('Escape')
  await input.press('Escape')
  assert.equal(await input.inputValue(), '')
  await input.press('ArrowUp')
  assert.equal(await input.inputValue(), draft)
  await page.keyboard.press('Control+n')
  await waitForCli()
  await page.keyboard.press('Control+h')
  await chooseSession('请帮我检查这份草稿')
  await closeHistory()
  assert.equal(await input.inputValue(), draft)
  await input.fill('')

  async function dismissDialog() {
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  }
  const settings = page.locator('.settings')
  async function openSettings() {
    await page.keyboard.press('Control+,')
    await settings.locator('[data-page="general"][aria-current="page"]').waitFor()
    await settings.locator('h1').waitFor()
  }
  async function closeSettings() {
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    assert.equal(await page.locator('main').evaluate((el) => el.inert), false)
  }
  async function chooseTheme(dark) {
    await openSettings()
    await settings.getByRole('button', { name: dark ? /^(深色|Dark)$/ : /^(浅色|Light)$/ }).click()
    await closeSettings()
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), dark)
  }
  await chooseTheme(true)
  await screenshot('dark-home')
  await chooseTheme(false)
  console.log(
    'input ready',
    page.url(),
    await page.evaluate(() => performance.getEntriesByType('paint').map((p) => [p.name, p.startTime])),
  )
  await openSettings()
  await settings.getByText('English', { exact: true }).click()
  assert.equal(await settings.locator('h1').innerText(), 'General')
  assert.deepEqual(
    await settings.locator('nav [data-page]').evaluateAll((links) => links.map((el) => el.dataset.page)),
    ['general', 'keys', 'about', 'mcp', 'skills', 'instructions', 'memory'],
  )
  await screenshot('settings')
  await settings.locator('[data-page="keys"]').click()
  await settings.locator('[data-page="keys"][aria-current="page"]').waitFor()
  assert.equal(await settings.locator('h1').innerText(), 'Keyboard shortcuts')
  const shortcuts = (await settings.locator('.settings-row kbd').allTextContents()).map((text) =>
    text.trim(),
  )
  assert.ok(shortcuts.includes('Ctrl ,'))
  assert.ok(shortcuts.includes('Ctrl H'))
  assert.equal(await settings.locator('.kernel').count(), 0)
  await closeSettings()
  const floating = page.locator('.floating')
  const checkAnchor = async (selector) => {
    await waitForMotion(floating)
    const a = await page.locator(selector).boundingBox(),
      b = await floating.boundingBox()
    assert.ok(Math.abs(a.y - b.y - b.height - 6) < 2, JSON.stringify({ a, b }))
    assert.ok(b.y >= 46)
  }
  await page.locator('.bar .mode').click()
  await checkAnchor('.bar .mode')
  assert.equal(await page.locator('.floating .option .mode-icon').count(), 6)
  await screenshot('permissions')
  await page.locator('.floating .option').filter({ hasText: 'Bypass permissions' }).click()
  await page.locator('dialog .danger').click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  await page.locator('.bar .mode').filter({ hasText: 'Bypass permissions' }).waitFor()
  await page.locator('.bar .mode').click()
  await page.locator('.floating button.option').first().click()
  await page.locator('.bar .mode').filter({ hasText: 'Default' }).waitFor()
  await floating.waitFor({ state: 'hidden' })
  await historyButton.click()
  await history.locator('.session .main').first().waitFor()
  await history.locator('.items[aria-busy="false"]').waitFor()
  assert.equal(await history.locator('.heading button[title="Refresh"]').count(), 0)
  await page.evaluate(() => {
    const list = document.querySelector('.history .items')
    window.historyMutations = []
    window.historyObserver = new MutationObserver((records) => {
      for (const record of records) window.historyMutations.push(record.type)
    })
    window.historyObserver.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    })
  })
  await modelButton.click()
  await checkAnchor('.bar .model')
  const localModel = page.locator('.floating .model-option').filter({ hasText: 'Local Model' })
  await localModel.waitFor()
  assert.equal((await localModel.innerText()).trim(), 'Local Model')
  assert.equal(await localModel.getAttribute('title'), 'Local Model')
  assert.equal(await page.locator('.recent-item').count(), 3)
  await screenshot('model-choice')
  const modelMenu = page.locator('.floating.choice')
  const originalMenu = await modelMenu.elementHandle()
  // Keep the pointer in the same popup throughout the CLI round trips.
  async function chooseSetting(selector, label, display) {
    await modelMenu.locator(selector).filter({ hasText: label }).click()
    await display.filter({ hasText: label }).waitFor()
    await modelMenu
      .locator(selector + '[aria-pressed="true"]:enabled')
      .filter({ hasText: label })
      .waitFor()
    assert.equal(await modelButton.getAttribute('aria-expanded'), 'true')
    assert.ok(
      await modelMenu.evaluate(
        (menu, original) => menu === original && menu.matches(':hover'),
        originalMenu,
      ),
      'The hovered model menu must survive a selection of ' + label,
    )
  }
  await chooseSetting('.model-option', /^Opus\b/, modelButton.locator('.ellipsis'))
  await chooseSetting('.model-option', /^Sonnet 5\.5\s*$/, modelButton.locator('.ellipsis'))
  await chooseSetting('.steps button', /^\s*Medium\s*$/, modelButton.locator('.effort'))
  assert.equal(
    await page.locator('.floating .reset, .floating .custom, .floating .additional').count(),
    0,
  )
  await chooseSetting('.steps button', /^\s*High\s*$/, modelButton.locator('.effort'))
  await originalMenu.dispose()
  assert.deepEqual(
    await page.evaluate(() => {
      window.historyObserver.disconnect()
      return window.historyMutations
    }),
    [],
    'Model and effort changes must not mutate history rows',
  )
  await page.mouse.move(2, 2)
  await modelMenu.waitFor({ state: 'hidden' })
  assert.equal(await modelButton.getAttribute('aria-expanded'), 'false')
  await closeHistory()
  for (const dismiss of [
    () => page.keyboard.press('Escape'),
    () => input.click({ position: { x: 6, y: 8 } }),
  ]) {
    await modelButton.click()
    await modelMenu.waitFor()
    await dismiss()
    await modelMenu.waitFor({ state: 'hidden' })
    assert.equal(await modelButton.getAttribute('aria-expanded'), 'false')
  }
  await page.locator('.tokens').hover()
  await page
    .locator('.tip')
    .filter({ hasText: /% left/ })
    .waitFor()
  await sleep(300)
  await screenshot('context')
  await page.locator('.tokens').click()
  await page.locator('dialog .part').first().waitFor()
  await screenshot('context-details')
  await dismissDialog()
  await page.locator('.composer textarea').fill('/')
  await checkAnchor('.composer textarea')
  await screenshot('suggestions')
  assert.equal(await page.locator('.tip').isVisible(), false)
  await page.locator('.composer textarea').fill('')
  await floating.waitFor({ state: 'hidden' })
  await openSettings()
  await settings.getByText('简体中文', { exact: true }).click()
  await closeSettings()
  async function send(text) {
    await input.fill(text)
    await input.press('Enter')
  }
  assert.equal(await activity.count(), 0)
  const checkReviewEdge = await trackInputEdge()
  await send('CCG_TEST')
  await page.getByText(/允许一次|Allow once/).waitFor({ timeout: 25000 })
  await screenshot('permit')
  await page.getByText(/允许一次|Allow once/).click()
  await page.getByText('Which language?').first().waitFor()
  await screenshot('question')
  await page.locator('.option').first().click()
  await page.getByText(/提交|Submit/).click()
  await page.getByText(/Local test passed/).waitFor()
  assert.equal(await dividers.count(), 1, 'First prompt has its own timestamp')
  assert.equal(
    (await page.locator('.thread .time-divider + article.user .prompt').innerText()).trim(),
    'CCG_TEST',
  )
  const firstFold = page.locator('.thread .timeline > .process > .summary[aria-expanded="false"]')
  await firstFold.waitFor()
  assert.match(await firstFold.locator('.label').innerText(), /^用时(?:不到)?\s*\d+(?:小时|分|秒)/)
  assert.equal(await summaries.count(), 1)
  await screenshot('fold')
  await checkReviewEdge()
  await page.keyboard.press('Control+o')
  await page.locator('.thread .process-body > .tool').first().waitFor()
  assert.equal(await page.locator('.thread .process-body .summary').count(), 0)
  await screenshot('expanded')
  await page.keyboard.press('Control+o')
  await firstFold.waitFor()
  assert.ok(cwd && existsSync(cwd) && readdirSync(cwd).some((s) => s.startsWith('sample-')))
  await input.press('Escape')
  await input.press('Escape')
  await page.locator('dialog .entry').first().waitFor()
  await dismissDialog()
  await send('/rewind')
  await page.locator('dialog .entry').first().click()
  await page.locator('dialog .restore-files').click()
  await page.locator('dialog .danger').waitFor()
  await screenshot('rewind')
  await page.locator('dialog .danger').click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  assert.ok(!readdirSync(cwd).some((s) => s.startsWith('sample-')))
  const priorQuestion = '检查一下切换会话后的权限设置。'
  await send(priorQuestion)
  await page
    .getByText(/Local test passed/)
    .nth(1)
    .waitFor()
  await page.locator('.thread .status').waitFor({ state: 'hidden' })
  await mode.click()
  await page.locator('.floating .option').filter({ hasText: '接受编辑' }).click()
  await mode.filter({ hasText: '接受编辑' }).waitFor()
  await page.keyboard.press('Control+h')
  await activeSession.filter({ hasText: 'CCG_TEST' }).waitFor()
  await screenshot('resume')
  const current = await input.elementHandle()
  await activeSession.click()
  await waitForCli()
  assert.ok(
    await current.evaluate((el) => el.isConnected),
    'Clicking the active session must not restart it',
  )
  await chooseSession('工具调用分组')
  await mode.filter({ hasText: '接受编辑' }).waitFor()
  await chooseSession('CCG_TEST')
  await mode.filter({ hasText: '接受编辑' }).waitFor()
  await closeHistory()
  await mode.click()
  await page.locator('.floating .option').filter({ hasText: '默认权限' }).click()
  await mode.filter({ hasText: '默认权限' }).waitFor()
  await summaries.first().waitFor()
  const originalQuestion = '重新打开项目时，工具列表也会保留展开状态吗？'
  const revisedQuestion = '请再检查一下重新打开项目时的滚动位置。'
  const prompts = page.locator('.thread article.user .prompt')
  const answers = page.locator('.thread').getByText(/Local test passed/)
  const cancelEdit = page.locator('.composer button.cancel-edit')
  const savedDraft = '还要检查窄窗口中的工具列表。'
  await send(originalQuestion)
  await answers.nth(2).waitFor()
  await page.locator('.thread .status').waitFor({ state: 'hidden' })
  await screenshot('reopened')
  const originalPrompts = ['CCG_TEST', priorQuestion, originalQuestion]
  assert.deepEqual(await prompts.allTextContents(), originalPrompts)
  const conversation = () => page.locator('.thread article').allInnerTexts()
  const originalConversation = await conversation()
  async function beginEdit(index, capture = false) {
    const bubble = page.locator('.thread article.user').nth(index)
    const prompt = bubble.locator('.prompt')
    const actions = bubble.locator('.actions')
    await page.bringToFront()
    await prompt.hover()
    const pencil = actions.locator('button.edit-message')
    await pencil.waitFor()
    if (capture) {
      await page.waitForFunction(
        (el) => getComputedStyle(el).opacity === '1',
        await actions.elementHandle(),
        { timeout: 3000 },
      )
      await screenshot('edit-actions')
      const a = await actions.boundingBox()
      const p = await prompt.boundingBox()
      assert.ok(a.x >= p.x + p.width - 1, 'Message actions must sit to the right of the bubble')
      assert.ok(a.x + a.width <= (await page.evaluate(() => innerWidth)) + 1)
      assert.equal(await actions.evaluate((el) => getComputedStyle(el).opacity), '1')
    }
    await pencil.click()
    await cancelEdit.waitFor()
    await page.mouse.move(2, 2)
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.equal(await input.inputValue(), originalPrompts[index])
    assert.deepEqual(await prompts.allTextContents(), originalPrompts.slice(0, index))
    assert.equal(await answers.count(), index)
    const cancel = await cancelEdit.boundingBox()
    const submit = await page.locator('.composer button.send').boundingBox()
    assert.equal(cancel.height, submit.height)
    assert.ok(
      await cancelEdit.evaluate(
        (button) =>
          parseFloat(getComputedStyle(button).borderTopWidth) * devicePixelRatio >= 0.99 &&
          parseFloat(getComputedStyle(button).borderRadius) >= button.offsetHeight / 2,
      ),
    )
    assert.ok(cancel.x + cancel.width <= submit.x + 1, 'Cancel goes to the left of Send')
  }
  async function checkCanceledEdit() {
    await cancelEdit.waitFor({ state: 'hidden' })
    await answers.nth(2).waitFor()
    assert.deepEqual(await conversation(), originalConversation)
    assert.equal(await input.inputValue(), savedDraft)
    assert.equal(await page.locator('dialog[open]').count(), 0)
  }
  // Editing previews the earlier conversation. Neither cancel path may commit a rewind.
  await input.fill(savedDraft)
  await input.press('Control+a')
  await input.click({ button: 'right' })
  await menuAction('paste').waitFor()
  assert.ok(await menuAction('cut').isEnabled())
  await page.keyboard.press('Escape')
  assert.equal(await input.inputValue(), savedDraft)
  await prompts.last().click({ button: 'right' })
  await menuAction('copy-message').waitFor()
  await menuAction('edit-message').click()
  await cancelEdit.waitFor()
  assert.equal(await input.inputValue(), originalQuestion)
  await cancelEdit.click()
  await checkCanceledEdit()
  await beginEdit(1, true)
  await screenshot('editing')
  await input.fill('这句改写将被取消。')
  await cancelEdit.click()
  await checkCanceledEdit()
  await beginEdit(0)
  assert.equal(await page.locator('.thread .timeline > *, .recent-item').count(), 0)
  assert.equal(await page.locator('.center').isVisible(), false)
  await input.fill('第一条消息也可以编辑。')
  assert.equal(await input.inputValue(), '第一条消息也可以编辑。')
  await input.press('Escape')
  await checkCanceledEdit()

  await input.fill('')
  await beginEdit(2)
  await send(revisedQuestion)
  async function verifyRevision() {
    await cancelEdit.waitFor({ state: 'hidden' })
    await answers.nth(2).waitFor()
    await page.locator('.thread .status').waitFor({ state: 'hidden' })
    assert.deepEqual(await prompts.allTextContents(), ['CCG_TEST', priorQuestion, revisedQuestion])
    assert.equal(await answers.count(), 3)
    assert.ok(!(await page.locator('.thread').innerText()).includes(originalQuestion))
  }
  await verifyRevision()
  // Reopen the real CLI history to catch a cosmetic edit that left the old branch active.
  await page.keyboard.press('Control+h')
  await chooseSession('工具调用分组')
  await chooseSession('CCG_TEST')
  await closeHistory()
  await verifyRevision()
  await send('CCG_SLOW_TEST 整理测试记录')
  await page.locator('.thread .status img').waitFor()
  await send('/btw CCG_SIDE_TEST 侧问会打断主任务吗？')
  await page
    .locator('.side-chat')
    .getByText(/不会。主任务会继续运行/)
    .waitFor()
  assert.ok(await page.locator('.thread .status img').isVisible())
  const sideInput = page.locator('.side-chat textarea')
  await sideInput.fill('CCG_SIDE_NEXT 还记得我刚才问了什么吗？')
  await sideInput.press('Enter')
  await page
    .locator('.side-chat')
    .getByText(/记得。你刚才问的是/)
    .waitFor()
  assert.ok(await page.locator('.thread .status img').isVisible())
  assert.ok(!(await page.locator('.thread').innerText()).includes('CCG_SIDE'))
  await screenshot('side-chat')
  assert.equal(await page.locator('.dock .status').count(), 0)
  await page.locator('.thread .timeline > .status').waitFor()
  const motion = await page.locator('.surface .scroll').evaluate(async (feed) => {
    const status = feed.querySelector('.timeline .status')
    const start = status.getBoundingClientRect().top
    const orig = feed.scrollTop
    feed.scrollTop = 0
    await new Promise((r) => requestAnimationFrame(r))
    const delta = status.getBoundingClientRect().top - start
    feed.scrollTop = orig
    return { orig, delta }
  })
  assert.ok(motion.orig > 0 && Math.abs(motion.orig - motion.delta) < 1, JSON.stringify(motion))
  console.log('Status moved with messages', motion)
  await page
    .locator('.thread')
    .getByText(/主任务已完成/)
    .waitFor()
  await closePanel.click()
  await page.locator('.thread .status img').waitFor({ state: 'hidden' })
  await page.locator('header [title*="Claude Code"]').click()
  await page.locator('dialog button.primary').click()
  await page.locator('.xterm').waitFor()
  await sleep(2400)
  await screenshot('native')
  await page.locator('header .back').click()
  await summaries.first().waitFor()
  await screenshot('return')
  await page.keyboard.press('Control+h')
  await chooseSession('工具调用分组')
  await closeHistory()
  await summaries.first().waitFor()
  const anchor = await sideButton.boundingBox()
  await sideButton.click()
  await sideInput.waitFor()
  assert.deepEqual(await closePanel.boundingBox(), anchor)
  assert.equal(await page.locator('.side-header [role=tab]').count(), 1)
  await screenshot('side-launcher')
  await page.locator('.side-header .expand-panel').click()
  assert.deepEqual(await closePanel.boundingBox(), anchor)
  await page.locator('.side-header .expand-panel').click()
  await send('/agents')
  const agentsTab = page.locator('#tab-agents')
  await agentsTab.click()
  const agent = page.locator('.agents .agent').filter({ hasText: '整理测试记录' })
  const agentDetail = page
    .locator('.agents')
    .getByText(/共 14 项测试全部通过/)
    .first()
  await agent.waitFor()
  await page.mouse.move(2, 2)
  await screenshot('agents-list')
  await agent.click()
  await agentDetail.waitFor()
  await modelButton.locator('.effort').waitFor()
  await page.mouse.move(2, 2)
  await screenshot('agents')
  for (const tab of ['tasks', 'monitor', 'question']) {
    if (tab === 'question') await page.locator('#tab-question').click()
    else if (tab === 'tasks') {
      const entries = await expandTasks(2)
      // Restored checklists may still say in_progress after a turn ended.
      assert.equal(await entries.locator('.task-metrics').count(), 0)
      assert.match(await entries.first().innerText(), /检查长会话滚动位置/)
      assert.match(await entries.last().innerText(), /整理回归测试报告/)
      assert.equal(await page.locator('.dock [data-side]').count(), 0)
      await entries.last().click()
    } else await send('/' + tab)
    await page.locator('#tab-' + tab + '[aria-selected="true"]').waitFor()
    await agentDetail.waitFor({ state: 'hidden' })
    if (tab === 'tasks') {
      const checklist = page.locator('#view-tasks')
      await checklist
        .getByText(/检查长会话滚动位置/)
        .first()
        .waitFor()
      await checklist
        .getByText(/整理回归测试报告/)
        .first()
        .waitFor()
      assert.equal(await checklist.locator('.todo').count(), 4)
      assert.equal(await checklist.locator('.todo.done').count(), 2)
    }
    await page.mouse.move(2, 2)
    await screenshot('tab-' + tab)
  }
  await agentsTab.click()
  await agentDetail.waitFor()
  await send('/status')
  await page.locator('#view-status .session-info [data-action=mcp]').click()
  await page.locator('#view-mcp .session-info').waitFor()
  assert.deepEqual(await closePanel.boundingBox(), anchor)
  await closePanel.click()
  await sideButton.click()
  await sideInput.waitFor()
  assert.equal(await page.locator('.side-header [role=tab]').count(), 1)
  await closePanel.click()
  // Interleave two projects only in this run's throwaway fixture set. Otherwise
  // flattening the project groups would accidentally pass the recency check.
  assert.match(cwd, /[\\/]ccg-test-[^\\/]+[\\/]demo-project$/)
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  const fixtures = join(cwd, '..', '.claude', 'projects', 'ccg-test-fixtures')
  // Both fixture transcripts contain one user message. Age the actual
  // message as well as the file, since metadata writes can change mtime.
  function ageFixture(title, hours) {
    const file = readdirSync(fixtures)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => join(fixtures, name))
      .find((path) => readFileSync(path, 'utf8').includes(title))
    assert.ok(file)
    assert.equal(realpathSync.native(file), file)
    const row = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(row.type, 'user')
    assert.equal(row.message.content, title)
    const when = new Date(Date.now() - hours * 3600000)
    row.timestamp = when.toISOString()
    writeFileSync(file, JSON.stringify(row) + '\n')
    utimesSync(file, when, when)
  }
  const notesTitle = '整理 notes 项目的文档'
  const oldTitle = '统一暗色主题的代码高亮'
  ageFixture(notesTitle, 3)
  ageFixture(oldTitle, 80)
  await page.keyboard.press('Control+h')
  await chooseSession('窗口恢复')
  const processSummary = page.locator('.thread .process > .summary')
  await processSummary.waitFor()
  assert.equal(await processSummary.getAttribute('aria-expanded'), 'false')
  assert.equal(await summaries.count(), 1)
  await processSummary.click()
  await page.locator('.thread .process-body').waitFor()
  assert.equal(await summaries.count(), 3)
  await screenshot('work-expanded')
  await processSummary.click()
  // Only the second prompt follows a 45-minute break. The fixture may straddle midnight.
  assert.equal(await dividers.count(), 2)
  for (const stamp of await dividers.allInnerTexts())
    assert.match(stamp.trim(), /^(今天|昨天)\s+([01]\d|2[0-3]):[0-5]\d$/)
  assert.match(
    await page.locator('.thread .time-divider + article.user .prompt').last().innerText(),
    /新消息到达时/,
  )
  await page.mouse.move(2, 2)
  await input.focus()
  const feed = page.locator('.surface .scroll')
  await feed.evaluate((el) => (el.scrollTop = 0))
  await dividers.first().scrollIntoViewIfNeeded()
  await screenshot('history-sidebar')
  const folders = history.locator('.project .folder')
  const entries = history.locator('.session .main')
  const pointed = history.locator('.session.pointed .main')
  const projectsMode = history.locator('[data-mode="projects"]')
  const recentsMode = history.locator('[data-mode="recents"]')
  const historyDraft = '再确认一下新消息到达时的阅读位置。'
  const editor = await input.elementHandle()
  const beforeBrowsing = await conversation()
  const expanded = () => history.locator('.folder[aria-expanded="true"] .ellipsis').allTextContents()
  async function checkHistoryMode(recent) {
    await history.waitFor()
    assert.equal(await projectsMode.getAttribute('aria-pressed'), String(!recent))
    assert.equal(await recentsMode.getAttribute('aria-pressed'), String(recent))
    assert.ok(await editor.evaluate((el) => el.isConnected))
    assert.equal(await input.inputValue(), historyDraft)
    assert.deepEqual(await conversation(), beforeBrowsing)
  }
  async function checkHighlight() {
    await activeSession.filter({ hasText: '窗口恢复' }).waitFor()
    assert.equal(await activeSession.getAttribute('aria-current'), 'page')
    await activeSession.locator('.state').waitFor({ state: 'detached' })
    assert.equal(await entries.locator('time').count(), 0)
    const rows = await entries.evaluateAll((nodes) =>
      nodes.map((row) => {
        const title = row.querySelector('.ellipsis')
        const state = row.querySelector('.state')
        return {
          title: title.textContent,
          labeled:
            !state ||
            state.getAttribute('aria-label') ||
            state.querySelector('[role="img"]')?.getAttribute('aria-label'),
          singleLine: getComputedStyle(title).whiteSpace === 'nowrap',
        }
      }),
    )
    assert.ok(
      rows.every((row) => row.singleLine && row.labeled),
      JSON.stringify(rows),
    )
    return rows.map((row) => row.title)
  }
  await input.fill(historyDraft)
  await checkHistoryMode(false)
  const oldProjects = history.locator('[data-older=projects]')
  const oldChats = history.locator('[data-older^="old/"]')
  const oldRecent = history.locator('[data-older=recents]')
  assert.equal(await folders.count(), 2)
  assert.equal(await entries.filter({ hasText: oldTitle }).count(), 0)
  await oldChats.first().click()
  await entries.filter({ hasText: oldTitle }).waitFor()
  await oldChats.first().click()
  assert.equal(await oldProjects.getAttribute('aria-expanded'), 'false')
  await screenshot('history-older')
  await oldProjects.click()
  assert.equal(await folders.count(), 8)
  for (const folder of await folders.all()) {
    if ((await folder.getAttribute('aria-expanded')) === 'true') await folder.click()
  }
  await entries.first().waitFor({ state: 'detached' })
  assert.equal(await entries.count(), 0)
  await page.mouse.move(2, 2)
  await screenshot('collapsed-projects')
  const steps = await folders.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().top),
  )
  for (let i = 1; i < steps.length; i++) assert.ok(Math.abs(steps[i] - steps[i - 1] - 32) < 0.2)
  // Search exposes matching rows, without resetting the saved folder choices.
  await page.keyboard.press('Control+k')
  await history.locator('.searchbox input:focus').waitFor()
  await search.fill('项目的文档')
  assert.equal(await folders.count(), 7)
  assert.equal((await expanded()).length, 7)
  assert.equal(await entries.count(), 7)
  await search.press('ArrowDown')
  await pointed.filter({ hasText: notesTitle }).waitFor()
  await search.press('ArrowDown')
  await pointed.filter({ hasText: '整理 app 项目的文档' }).waitFor()
  await search.press('ArrowUp')
  await pointed.filter({ hasText: notesTitle }).waitFor()
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  assert.equal(await folders.count(), 8)
  await entries.first().waitFor({ state: 'detached' })
  assert.equal(await entries.count(), 0)
  assert.deepEqual(await expanded(), [])
  await closeHistory()
  await historyButton.click()
  await checkHistoryMode(false)
  await oldProjects.click()
  await folders.nth(7).waitFor()
  assert.equal(await entries.count(), 0)

  // Keep the active project expanded for the rest of the session tests.
  const opened = ['demo-project', 'notes', 'gallery']
  for (const name of opened) await folders.filter({ hasText: name }).click()
  assert.deepEqual(await expanded(), opened)
  await checkHighlight()
  await search.fill('整理 shared')
  await entries.filter({ hasText: '整理 shared 项目的文档' }).waitFor()
  await history.locator('.searchbox button').click()
  assert.deepEqual(await expanded(), opened)
  await input.focus()
  await page.mouse.move(2, 2)
  await screenshot('history-projects')

  await recentsMode.click()
  await checkHistoryMode(true)
  assert.equal(await folders.count(), 0)
  assert.equal(await entries.filter({ hasText: oldTitle }).count(), 0)
  await oldRecent.click()
  const titles = await checkHighlight()
  const ordered = [
    notesTitle,
    '优化长对话的加载速度',
    '统一暗色主题的代码高亮',
    ...['app', 'shared', 'gallery', 'desktop', 'docs', 'examples'].map(
      (name) => '整理 ' + name + ' 项目的文档',
    ),
  ]
  assert.deepEqual(
    titles.filter((title) => ordered.includes(title)),
    ordered,
  )
  for (const title of ['修复窗口恢复时的滚动位置', '工具调用分组与增量渲染']) {
    assert.ok(titles.includes(title) && titles.indexOf(title) < titles.indexOf(notesTitle))
  }
  await input.focus()
  await page.mouse.move(2, 2)
  await screenshot('history-recents')
  await activeSession.click({ button: 'right' })
  await menuAction('copy-title').waitFor()
  await menuAction('copy-path').waitFor()
  await menuAction('resume').waitFor()
  await screenshot('context-menu')
  await page.keyboard.press('Escape')
  await checkHistoryMode(true)
  await closeHistory()
  await page.keyboard.press('Control+k')
  await history.locator('.searchbox input:focus').waitFor()
  await checkHistoryMode(true)
  assert.equal(await folders.count(), 0)
  await search.fill('窗口恢复')
  await search.press('ArrowDown')
  await pointed.filter({ hasText: '窗口恢复' }).waitFor()
  await search.press('Enter')
  await page.locator('.composer textarea:focus').waitFor()
  await search.fill('')
  await checkHistoryMode(true)
  await projectsMode.click()
  await checkHistoryMode(false)
  await oldProjects.click()
  assert.deepEqual(await expanded(), opened)
  await checkHighlight()
  await input.fill('')
  await closeHistory()
  await feed.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await screenshot('sample-chat')
  await send('/btw 这个判断会不会影响向上翻阅历史？')
  await page
    .locator('.side-chat')
    .getByText(/阅读位置/)
    .waitFor()
  await page.mouse.move(2, 2)
  await screenshot('side-example')
  assert.equal(await page.locator('.dock .status').count(), 0)
  await closePanel.click()
  await page.keyboard.press('Control+o')
  assert.equal(await page.locator('.thread .tool').count(), 5)
  await screenshot('sample-tools')
  await page.mouse.move(300, 320)
  await page.mouse.wheel(0, -900)
  await sleep(300)
  await screenshot('fade')
  await page
    .locator('.jump')
    .click({ timeout: 1500 })
    .catch(() => {})
  await page.mouse.move(2, 2)
  await chooseTheme(true)
  await screenshot('sample-dark')
  await chooseTheme(false)
  await page.keyboard.press('Control+o')
  async function checkProgress(row) {
    await row.locator('.progress').waitFor({ timeout: 2500 })
    const info = await row.evaluate((el) => {
      const type = (node) => {
        const { fontSize, lineHeight } = getComputedStyle(node)
        return { fontSize, lineHeight }
      }
      const progress = el.querySelector('.progress')
      return {
        height: el.getBoundingClientRect().height,
        color: getComputedStyle(el).color,
        label: type(el.matches('.status') ? el : el.querySelector('.label')),
        progress: type(progress),
        text: el.textContent,
        arrows: progress.querySelectorAll('.arrow,svg').length,
      }
    })
    assert.equal(info.arrows, 0)
    assert.doesNotMatch(info.text, /[↓≈]/)
    assert.deepEqual(info.progress, info.label)
    return info
  }
  await send('可以再检查一下滚动条的边缘吗？')
  const statusLine = page.locator('.thread .timeline .status').filter({ hasText: '正在思考' })
  await statusLine.waitFor({ timeout: 3000 })
  await statusLine.locator('.progress').filter({ hasText: /\d+s/ }).waitFor({ timeout: 2800 })
  await checkProgress(statusLine)
  await screenshot('thinking')
  // Browsing history should leave a running turn and its CLI session alone.
  const thinking = await page.locator('.thread .status').elementHandle()
  await page.keyboard.press('Control+h')
  await activeSession.filter({ hasText: '窗口恢复' }).waitFor()
  await activeSession.click()
  await closeHistory()
  assert.ok(await thinking.evaluate((el) => el.isConnected))
  await page
    .locator('.thread')
    .getByText(/主任务已完成/)
    .waitFor()
  await page.locator('.thread .timeline .status').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.dock .status').count(), 0)

  // Inspect the new group in isolation. Older turns legitimately show totals.
  const groups = page.locator('.thread .timeline > section')
  const previous = await groups.count()
  const commands = groups.nth(previous)
  const heading = commands.locator(':scope > button.summary')
  const answer = page.locator('.thread').getByText('项目构建成功，自动化测试也全部通过。')
  async function checkPending() {
    assert.equal(await answer.count(), 0)
    assert.equal(await heading.locator('.count').count(), 0)
    assert.equal(await page.locator('.thread .timeline .status').count(), 0)
    assert.ok((await heading.boundingBox()).height < 26)
    await heading.locator('.progress').filter({ hasText: 'tokens' }).waitFor({ timeout: 1500 })
    await checkProgress(heading)
    assert.doesNotMatch(
      await heading.innerText(),
      /\d+\s*(条命令|次工具调用)|sleep 1|echo |BUILD_OK|TESTS_OK/,
    )
  }
  await send('帮我核对一下项目构建和测试结果。')
  const liveHeading = await heading.elementHandle()
  // A brief return to Thinking between commands can be gone by the next Playwright poll.
  await liveHeading.evaluate((el) => {
    window.thinkingFlashes = []
    window.tokenSamples = []
    const root = el.closest('.timeline')
    window.commandObserver = new MutationObserver(() => {
      if (!el.isConnected || el.closest('section')?.nextElementSibling?.matches('article')) return
      const label = el.querySelector('.label')?.textContent || ''
      const tokens = el.querySelector('.progress')?.textContent?.match(/(\d+) tokens/)?.[1]
      if (tokens && +tokens !== window.tokenSamples.at(-1)) window.tokenSamples.push(+tokens)
      const status = root.querySelector('.status')?.textContent || ''
      if (/正在思考|Thinking/i.test(label + status)) window.thinkingFlashes.push(label + status)
    })
    window.commandObserver.observe(root, { subtree: true, childList: true, characterData: true })
  })
  for (const [index, description, result] of [
    [0, '检查项目构建结果', 'BUILD_OK'],
    [1, '核对自动化测试结果', 'TESTS_OK'],
  ]) {
    await heading.filter({ hasText: description }).waitFor()
    assert.ok(
      await heading.evaluate((el, original) => el === original, liveHeading),
      'Consecutive live commands must share one header',
    )
    await checkPending()
    await heading.locator('.tool-icon.active').waitFor()
    if (index === 0) {
      const commands = await heading
        .locator('.tool-icon .commands')
        .first()
        .evaluate((node) => {
          const animation = node.getAnimations()[0]
          const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
          const frame = () => {
            const css = getComputedStyle(node)
            return {
              y: new DOMPoint(8, 8).matrixTransform(node.getCTM()).y,
              stroke: css.stroke,
              width: css.strokeWidth,
              opacity: css.opacity,
            }
          }
          const a = frame()
          if (animation) animation.currentTime = 0
          const b = frame()
          if (animation) animation.currentTime = 800
          const c = frame()
          return { a, b, c, reduced }
        })
      assert.equal(commands.a.width, '1px')
      if (!commands.reduced) {
        assert.ok(commands.c.y < commands.b.y)
        assert.equal(commands.b.opacity, '1')
        assert.equal(commands.c.opacity, '1')
        assert.equal(commands.b.stroke, commands.c.stroke)
      }
      console.log('Terminal icon geometry', commands.b.y, commands.c.y, commands.a.width)
    }
    if (index === 1) {
      await page.mouse.move(2, 2)
      await screenshot('command-live')
    }
    await heading.click()
    const tool = commands.locator('.items .tool').nth(index)
    await tool.waitFor()
    await checkPending()
    await tool.locator('button.line').click()
    // Wait on actual CLI output, not a guessed execution time. The fixture
    // pauses here before starting the next command or sending prose.
    await tool
      .locator('.data pre')
      .filter({ hasText: new RegExp('^' + result + '$') })
      .waitFor()
    await heading.locator('.label').filter({ hasText: description }).waitFor({ timeout: 1500 })
    await heading.locator('.tool-icon[data-tool="Bash"]:not(.active)').waitFor()
    assert.equal(await tool.locator('.tool-icon.active').count(), 0)
    await checkPending()
    if (index === 0) await heading.click()
    await checkPending()
  }
  await answer.waitFor()
  assert.deepEqual(
    await page.evaluate(() => {
      window.commandObserver.disconnect()
      return window.thinkingFlashes
    }),
    [],
  )
  const observed = await page.evaluate(() => ({
    values: window.tokenSamples,
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
  }))
  console.log('Token changes', observed.values.length, observed.values.slice(0, 10))
  if (!observed.reduced) assert.ok(observed.values.length >= 4)
  await heading.filter({ hasText: /用时/ }).waitFor()
  assert.ok(await commands.evaluate((el) => el.matches('.process')))
  assert.equal(await heading.getAttribute('aria-expanded'), 'false')
  assert.match(await heading.locator('.label').innerText(), /^用时\s*[1-9]\d*(?:小时|分|秒)/)
  assert.equal(await commands.locator('.live, .progress, .tool-icon.active').count(), 0)
  await heading.locator('.arrow svg').waitFor()
  await commands.locator('.process-body').waitFor({ state: 'hidden' })
  assert.equal(await groups.count(), previous + 1)
  await liveHeading.dispose()
  await heading.scrollIntoViewIfNeeded()
  await page.mouse.move(2, 2)
  await screenshot('command-complete')
  async function foldStyle() {
    return heading.evaluate((el) => {
      const rect = (node) => {
        const { x, y, width, height } = node.getBoundingClientRect()
        return { x, y, width, height }
      }
      const arrow = el.querySelector('.arrow')
      const parts = [el, ...el.querySelectorAll('.glyph, .label, .arrow')]
      return {
        opacity: getComputedStyle(arrow).opacity,
        colors: parts.map((node) => getComputedStyle(node).color),
        layout: parts.map(rect),
      }
    })
  }
  const resting = await foldStyle()
  assert.equal(resting.opacity, '0')
  assert.equal(new Set(resting.colors).size, 1)
  await heading.hover()
  await screenshot('tool-hover')
  const hovered = await foldStyle()
  assert.equal(hovered.opacity, '1')
  assert.equal(new Set(hovered.colors).size, 1)
  assert.notEqual(hovered.colors[0], resting.colors[0])
  assert.deepEqual(hovered.layout, resting.layout, 'Hover should not move the tool header')
  await page.mouse.move(2, 2)

  // Explicit queueing is local and reversible while the main reply is pending.
  const timeline = page.locator('.thread .timeline')
  const queue = page.locator('.queue-slot:not([inert]) .row:not([inert])')
  const queued = '等这轮结束后，再帮我整理一份更新说明。'
  await send('整理一下本次改动的交互细节。')
  await timeline.locator('.status').waitFor()
  const checkQueueEdge = await trackInputEdge()
  await input.fill(queued)
  await input.press('Control+Enter')
  const edit = queue.locator('button.edit').filter({ hasText: queued })
  await edit.waitFor()
  assert.equal(await queue.count(), 1)
  const queueStyle = () => queue.evaluate((row) => getComputedStyle(row).backgroundColor)
  const normal = await queueStyle()
  await edit.hover()
  await screenshot('queue-hover')
  assert.notEqual(await queueStyle(), normal, 'Queued message must highlight on hover')
  async function verifyQueueAlignment() {
    const edges = await queue.first().evaluate((row) => {
      const composer = document.querySelector('.composer')
      const box = composer.getBoundingClientRect()
      const inset = parseFloat(getComputedStyle(composer).getPropertyValue('--shelf-inset'))
      const highlight = row.getBoundingClientRect()
      const remove = row.querySelector('button.icon').getBoundingClientRect()
      return {
        width: highlight.width,
        left: highlight.left - (box.left + inset),
        right: highlight.right - (box.right - inset),
        removeInset: highlight.right - remove.right,
      }
    })
    console.log('Queue alignment', edges)
    assert.ok(Math.abs(edges.left) < 0.1 && Math.abs(edges.right) < 0.1)
    assert.ok(edges.removeInset >= 0)
  }
  await verifyQueueAlignment()
  await queue.locator('button.icon').hover()
  assert.notEqual(await queueStyle(), normal)
  await page.keyboard.press('Control+b')
  await page.locator('.side-header').waitFor()
  await verifyQueueAlignment()
  await closePanel.click()
  for (let i = 0; i < 4; i++) {
    await input.fill('排队测试 ' + i)
    await input.press('Control+Enter')
  }
  assert.equal(await queue.count(), 5)
  await waitForMotion(page.locator('.queue'))
  assert.ok(await page.locator('.queue').evaluate((e) => e.scrollHeight > e.clientHeight))
  await verifyQueueAlignment()
  for (let i = 0; i < 4; i++) await queue.last().locator('button.icon').click()
  await queue.locator('button.icon').click()
  await page.locator('.queue').waitFor({ state: 'detached' })
  await page
    .locator('.dock')
    .evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)))
  await checkQueueEdge()
  await page.keyboard.press('Control+n')
  await waitForCli()
  await page.keyboard.press('Control+h')
  await chooseSession('窗口恢复')
  await closeHistory()
  await timeline
    .locator('.status')
    .filter({ hasText: /等待回复 · \d+s|Waiting for a response · \d+s/ })
    .waitFor({ timeout: 11500 })
  await screenshot('waiting')
  await timeline.getByText(/这次改动保留了阅读位置/).waitFor()
  await timeline.locator('.status').waitFor({ state: 'hidden' })
  assert.equal(await timeline.getByText(queued).count(), 0)
  assert.equal(await input.inputValue(), '')

  // Enter should reach the running CLI before it requests the next tool round.
  const allow = page.getByText(/允许一次|Allow once/).first()
  const adjusted = '先只看窄窗口，桌面版稍后再测。'
  await send('对比一下桌面和窄窗口的滚动表现。')
  const activeCommand = summaries.filter({ hasText: '核对不同窗口宽度下的滚动表现' })
  await activeCommand.or(allow).first().waitFor()
  if (await allow.isVisible()) await allow.click()
  await send(adjusted)
  await timeline.locator('article.user').filter({ hasText: adjusted }).waitFor()
  assert.equal(await queue.count(), 0)
  const adjustedReply = timeline.getByText(/已按新要求只检查窄窗口/)
  await adjustedReply.or(allow).first().waitFor()
  if (await allow.isVisible()) await allow.click()
  await adjustedReply.waitFor()
  await timeline.locator('.status').waitFor({ state: 'hidden' })
  assert.equal(await timeline.locator('article.user').filter({ hasText: adjusted }).count(), 1)
  await timeline.locator('article.user + article.user').filter({ hasText: adjusted }).waitFor()
  await screenshot('steer-complete')

  await send('CCG_RETRY_TEST 验证服务过载后的恢复')
  const retry = page.locator('.thread .status').filter({ hasText: /529.*服务过载/ })
  await retry.locator('.tool-icon.active[data-tool="Retry"]').waitFor()
  assert.equal(await retry.locator('img').count(), 0)
  await screenshot('retry')
  assert.equal(await timeline.locator('.summary.live').count(), 0)
  await timeline.getByText('Local test passed.', { exact: false }).first().waitFor({ timeout: 18000 })
  await retry.waitFor({ state: 'hidden' })
  assert.equal(await timeline.locator('.tool-icon.active[data-tool="Retry"]').count(), 0)
  assert.equal(await timeline.getByText(/后台活动|Background activity/).count(), 0)

  // A Monitor can start autonomous turns after the initial result, so run it last.
  assert.equal(await activity.count(), 0)
  await send('帮我留意一下预览服务的启动日志。')
  await toggleActivity.or(allow).first().waitFor()
  if (await allow.isVisible()) await allow.click()
  const monitor = await expandActivity('monitor', /监控|Monitor/)
  assert.match(await monitor.innerText(), /观察本地预览服务的启动日志/)
  assert.match(await monitor.locator('.task-metrics').innerText(), /\d+s/)
  assert.equal(await activityButton('commands').count(), 0)
  await monitor.click()
  await page.locator('#tab-monitor[aria-selected="true"]').waitFor()
  await page
    .locator('#view-monitor .job[aria-expanded="true"]')
    .filter({ hasText: '观察本地预览服务的启动日志' })
    .waitFor()
  await page.locator('#view-monitor .job-output').filter({ hasText: '本地预览已就绪' }).waitFor()
  await page.mouse.move(2, 2)
  await screenshot('monitor-live')
  const stopJob = page.locator('#view-monitor .job-stop')
  await stopJob.click()
  await stopJob.filter({ hasText: '确认停止' }).waitFor()
  assert.ok(await monitor.isVisible())
  await stopJob.click()
  await monitor.waitFor({ state: 'hidden', timeout: 5000 })
  await activity.waitFor({ state: 'detached' })
  await closePanel.click()
  assert.equal(await page.locator('.toast').count(), 0)
  // A real local Skill injects text using a synthetic user envelope.
  await page.keyboard.press('Control+n')
  await waitForCli()
  await send('CCG_SKILL_TEST')
  const skillDone = timeline.getByText('测试技能已加载。')
  await skillDone.or(allow).first().waitFor()
  if (await allow.isVisible()) await allow.click()
  await skillDone.waitFor()
  assert.deepEqual(await prompts.allTextContents(), ['CCG_SKILL_TEST'])
  await input.press('ArrowUp')
  assert.equal(await input.inputValue(), 'CCG_SKILL_TEST')
  await input.fill('')
  // These events are produced by the installed CLI, including background progress.
  await page.keyboard.press('Control+n')
  await waitForCli()
  const flowPrompt = 'CCG_WORKFLOW_TEST 请用工作流核对会话恢复与滚动体验。'
  const flowStart = '工作流已启动，我会等两项检查完成后汇总结果。'
  const flowAnswer = '会话恢复和滚动位置已检查，两个场景均通过。'
  const flowReplies = timeline.locator(':scope > article:not(.user) .prose')
  const flowDetails = timeline.locator('.process-body')
  async function expandWorkflowReply() {
    // Live receipts and replayed notifications belong to the same prompt.
    // Only the final report stays outside the process in either case.
    await flowReplies.filter({ hasText: flowAnswer }).waitFor({ timeout: 20000 })
    await firstFold.waitFor()
    assert.equal(await summaries.count(), 1)
    assert.deepEqual(await prompts.allTextContents(), [flowPrompt])
    assert.deepEqual(await flowReplies.allInnerTexts(), [flowAnswer])
    await input.press('Control+o')
    await flowDetails.waitFor()
    await flowDetails.getByText(flowStart, { exact: true }).waitFor()
    assert.equal(await flowDetails.count(), 1)
    assert.deepEqual(await flowReplies.allInnerTexts(), [flowAnswer])
  }
  await send(flowPrompt)
  await toggleActivity.or(allow).first().waitFor({ timeout: 20000 })
  if (await allow.isVisible()) await allow.click()
  const workflow = await expandActivity('workflows', /工作流|Workflows/)
  await workflow.click()
  const flowTab = page.locator('#tab-workflows')
  const unread = flowTab.locator('.symbol.unread')
  const workflows = page.locator('#view-workflows .workflows')
  const workers = workflows.locator('.worker')
  const phases = workflows.locator('.phase-title')
  const phaseStates = () =>
    phases.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-expanded')))
  const spinners = '#view-workflows .worker.running .run-icon .spin'
  const spinnerColors = await page.waitForFunction((selector) => {
    const icons = [...document.querySelectorAll(selector)]
    if (icons.length !== 2) return false
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const animations = icons.map((icon) => icon.getAnimations().find((a) => a.animationName === 'spin'))
    if (
      !animations.every((a) =>
        reduced ? !a : a?.playState === 'running' && a.startTime === animations[0].startTime,
      )
    )
      return false
    return icons.map((icon) => getComputedStyle(icon).color)
  }, spinners)
  for (const color of await spinnerColors.jsonValue()) {
    const rgb = color.match(/\d+/g).map(Number)
    assert.ok(Math.max(...rgb) - Math.min(...rgb) <= 16, 'Running indicators should be neutral')
  }
  assert.equal(await unread.count(), 0)
  await workflows.locator('.worker.running').filter({ hasText: '整理检查结果' }).waitFor()
  assert.deepEqual(await phaseStates(), ['false', 'true'])
  await waitForMotion(workflows)
  assert.match(await phases.first().innerText(), /2\s*\/\s*2/)
  assert.equal(await workers.count(), 1)
  await page.mouse.move(2, 2)
  await screenshot('workflow')
  await page.locator('.side-header .open-question').click()
  await page.locator('#tab-question[aria-selected="true"]').waitFor()
  assert.equal(await unread.count(), 0, 'Leaving a running workflow is not an update')
  await timeline.getByText(flowAnswer).waitFor({ timeout: 20000 })
  await workflow.waitFor({ state: 'detached' })
  assert.deepEqual(await prompts.allTextContents(), [flowPrompt])
  await unread.waitFor()
  assert.ok(
    await unread.evaluate((icon) => {
      const dot = getComputedStyle(icon, '::after')
      const [red, green, blue] = dot.backgroundColor.match(/\d+/g).map(Number)
      return (
        dot.content !== 'none' &&
        parseFloat(dot.width) > 0 &&
        parseFloat(dot.height) > 0 &&
        red > Math.max(green, blue)
      )
    }),
  )
  await flowTab.click()
  assert.equal(await unread.count(), 0)
  await workflows.locator('.stats[data-state="completed"]').waitFor()
  assert.deepEqual(await phaseStates(), ['false', 'false'])
  await phases.first().click()
  const restoreWorker = workers.filter({ hasText: '检查会话恢复' })
  await restoreWorker.click()
  await page.locator('#view-workflows .agents .detail').getByText('草稿恢复正常。').first().waitFor()
  assert.equal(await agentsTab.count(), 0)
  await page.locator('#view-workflows .agents .back').click()
  await restoreWorker.waitFor()
  assert.equal(await flowTab.getAttribute('aria-selected'), 'true')
  assert.deepEqual(await phaseStates(), ['true', 'false'])
  await phases.last().click()
  assert.equal(await workers.count(), 3)
  assert.equal(await workers.locator('.run-icon[data-state="completed"] .lucide-check').count(), 3)
  assert.equal(await workers.locator('.run-icon .spin, .side-chevron').count(), 0)
  assert.doesNotMatch(await workflows.innerText(), /Running|Completed|已完成|运行中/)
  await phases.first().click()
  assert.deepEqual(await phaseStates(), ['false', 'true'])
  const run = workflows.locator('.run')
  await run.click()
  await phases.first().waitFor({ state: 'detached' })
  assert.equal(await phases.count(), 0)
  await run.click()
  assert.deepEqual(await phaseStates(), ['false', 'true'])
  async function checkWorkflowIsolation() {
    await send('/agents')
    await page.locator('#view-agents .empty').filter({ hasText: '当前会话还没有子代理' }).waitFor()
    assert.equal(await page.locator('#view-agents .agent').count(), 0)
  }
  await checkWorkflowIsolation()
  assert.equal(await unread.count(), 0)
  await closePanel.click()
  await expandWorkflowReply()
  const inspectFlow = page.locator('.thread .tool .inspect[aria-label="查看工作流"]').first()
  const flowDetail = inspectFlow.locator('xpath=../..')
  await flowDetail.locator('.line').first().click()
  await flowDetail.locator('.workflow-progress').waitFor()
  assert.doesNotMatch(await flowDetail.innerText(), /wf_|\.claude[\\/]|export const meta/)
  await screenshot('workflow-summary')
  await inspectFlow.click()
  await workflows.locator('.stats[data-state="completed"]').waitFor()
  await closePanel.click()
  await page.keyboard.press('Control+n')
  await waitForCli()
  await page.keyboard.press('Control+h')
  await chooseSession('CCG_WORKFLOW_TEST')
  await closeHistory()
  assert.equal(await activity.count(), 0)
  await expandWorkflowReply()
  await input.press('Control+o')
  await flowDetails.waitFor({ state: 'detached' })
  await firstFold.waitFor()
  assert.deepEqual(await flowReplies.allInnerTexts(), [flowAnswer])
  await send('/workflows')
  await workflows.locator('.stats[data-state="completed"]').waitFor()
  assert.deepEqual(await phaseStates(), ['false', 'false'])
  await phases.first().click()
  await workers.filter({ hasText: '检查滚动位置' }).waitFor()
  await phases.last().click()
  assert.equal(await workers.count(), 3)
  await page.mouse.move(2, 2)
  const [rootBox, phaseBox, workerBox] = await Promise.all(
    [workflows.locator('.run'), phases, workers].map((loc) => loc.first().boundingBox()),
  )
  assert.ok(phaseBox.x > rootBox.x + 10 && workerBox.x > phaseBox.x + 10)
  assert.ok(Math.abs(phaseBox.x + phaseBox.width - workerBox.x - workerBox.width) < 2)
  await screenshot('workflow-history')
  await checkWorkflowIsolation()
  await closePanel.click()
  console.log('Native Workflow, active counts, subagent log and archive OK')
  // Keep the same rendered blocks and selection as more text arrives.
  await page.keyboard.press('Control+n')
  await waitForCli()
  await send('CCG_STABLE_STREAM_TEST')
  await timeline.locator('.tex-inline .katex').waitFor()
  await timeline
    .locator('.status')
    .filter({ hasText: /正在汇报|Reporting/ })
    .waitFor()
  // Highlighting can begin with just 'const versio'. Track that token,
  // then count mutations only after the last token and fence have arrived.
  const firstToken = await timeline.locator('.snippet code .hljs-keyword').elementHandle()
  await timeline.locator('.snippet code .hljs-number').filter({ hasText: '42' }).waitFor()
  await timeline.locator('.prose p').filter({ hasText: '在保留已完成段落' }).waitFor()
  assert.ok(await firstToken.evaluate((node) => node.isConnected))
  await page.evaluate(() => {
    const root = document.querySelector('.thread .prose')
    const first = root.querySelector('p')
    const snippet = root.querySelector('.snippet')
    const range = document.createRange()
    range.selectNodeContents(first.firstChild)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const state = {
      first,
      snippet,
      mutations: 0,
      selected: selection.toString(),
      initial: root.textContent.length,
    }
    const observer = new MutationObserver((records) => {
      state.mutations += records.length
    })
    for (const node of [first, snippet])
      observer.observe(node, { childList: true, subtree: true, characterData: true })
    window.streamCheck = { state, observer, root }
  })
  await timeline
    .getByText(/流式输出已完成/)
    .last()
    .waitFor()
  await timeline.locator('.status').waitFor({ state: 'hidden' })
  const stability = await page.evaluate(() => {
    const { state, observer, root } = window.streamCheck
    observer.disconnect()
    const result = {
      kept: state.first.isConnected && state.snippet.isConnected,
      mutations: state.mutations,
      sameSelection: !!state.selected && window.getSelection().toString() === state.selected,
      appended: root.textContent.length - state.initial,
    }
    window.getSelection().removeAllRanges()
    delete window.streamCheck
    return result
  })
  console.log('Stable Markdown while streaming', stability)
  assert.ok(stability.kept && stability.sameSelection && stability.appended > 60)
  assert.equal(stability.mutations, 0)
  // Narrow window, inline progress and Esc interruption.
  await page.keyboard.press('Control+n')
  await page.locator('.center').waitFor()
  await waitForCli()
  await page.setViewportSize({ width: 584, height: 660 })
  {
    await send('帮我核对一下项目构建和测试结果。')
    const hint = page.locator('.thread .summary.live')
    await hint.filter({ hasText: '检查项目构建结果' }).waitFor()
    const info = await checkProgress(hint)
    console.log('Desktop scaling at 584px', info)
    assert.ok(info.height <= 23)
    assert.equal(await page.locator('.thread .status').count(), 0)
    await screenshot('narrow-live')
    await input.press('Escape')
    const interrupted = page.locator('.thread .notice').filter({ hasText: /中断|Interrupted/ })
    await interrupted.waitFor()
    assert.equal(await interrupted.count(), 1)
    assert.equal(await interrupted.evaluate((el) => getComputedStyle(el).color), info.color)
    await screenshot('interrupted')
    await page.keyboard.press('Control+b')
    await sideInput.waitFor()
    await page.locator('.side-chat textarea').fill('草稿不会消失')
    await closePanel.click()
    await send('/agents')
    await page.locator('.side-header .open-question').click()
    await page.locator('#tab-agents').click()
    await page.locator('[data-close=agents]').click()
    assert.equal(await page.locator('.side-chat textarea').inputValue(), '草稿不会消失')
    await page.locator('[data-close=question]').click()
    await page.locator('aside').waitFor({ state: 'hidden' })
    await page.keyboard.press('Control+b')
    await sideInput.waitFor()
    await screenshot('narrow-panel')
  }
  // A long single-category list should scroll independently of its summary.
  await closePanel.click()
  await page.setViewportSize({ width: 1200, height: 800 })
  const title = '检查后台活动折叠'
  const subjects = [
    '检查布局',
    '核对快捷键',
    '测试任务跳转',
    ...Array.from({ length: 10 }, (_, i) => '核对第 ' + (i + 1) + ' 组测试结果'),
    '整理报告',
  ]
  const sessionId = randomUUID()
  let parentUuid = null
  const transcript = [
    ['user', title],
    ['assistant', [{ type: 'tool_use', id: 'list', name: 'TaskList', input: {} }]],
    [
      'user',
      [
        {
          type: 'tool_result',
          tool_use_id: 'list',
          content: subjects.map((name, i) => '#' + (i + 1) + ' [pending] ' + name).join('\n'),
        },
      ],
    ],
  ].map(([role, content]) => {
    const row = {
      type: role,
      uuid: randomUUID(),
      parentUuid,
      sessionId,
      cwd,
      timestamp: new Date().toISOString(),
      message: { role, content },
    }
    parentUuid = row.uuid
    return JSON.stringify(row)
  })
  writeFileSync(join(fixtures, sessionId + '.jsonl'), transcript.join('\n') + '\n', { flag: 'wx' })
  if (!(await history.isVisible())) await page.keyboard.press('Control+h')
  await page.keyboard.press('F5')
  await chooseSession(title)
  await closeHistory()
  const tasks = await expandTasks(subjects.length)
  assert.deepEqual(await tasks.locator('.detail').allInnerTexts(), subjects)
  await screenshot('activity-expanded')
  const expandedHeader = await activityHeader()
  await tasks.last().scrollIntoViewIfNeeded()
  assert.ok(await activity.locator('.activity-details').evaluate((el) => el.scrollTop > 0))
  assert.ok(
    await toggleActivity.evaluate((toggle) => {
      const { left, top, width, height } = toggle.getBoundingClientRect()
      return toggle.contains(document.elementFromPoint(left + width / 2, top + height / 2))
    }),
    'The summary should remain clickable after scrolling the list',
  )
  await toggleActivity.click()
  await activity.locator('.activity-details').waitFor({ state: 'detached' })
  assert.equal(await tasks.count(), 0)
  assert.equal(await toggleActivity.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await activityHeader(), expandedHeader, 'Collapse must preserve the summary row')
})
