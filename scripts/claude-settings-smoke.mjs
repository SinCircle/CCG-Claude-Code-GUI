// Windows · node scripts/claude-settings-smoke.mjs
// Exercise real Svelte controls in an isolated WebView-sized browser with in-memory Claude data.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

function desktop() {
  localStorage.setItem('cf:onboarding', 'done')
  const info = { path: 'C:\\Mock\\claude.exe', version: '2.1.350', channel: 'latest' }
  const options = { outputStyle: 'Explanatory' }
  const fixture = (window.fixture = { options, writes: [], scans: [] })
  function day(i, midnight) {
    const messages = fixture.empty ? 0 : ([9, 0, 12, 3, 5, 0, 7][i - 83] ?? (i * 23 + i * i) % 17)
    if (!messages) return { sessions: [], messages: {}, tools: 0, durationMs: 0, models: [] }
    const models = ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'].map((model, j) => {
      const weight = messages * [11, 6, 2][j] * (2 + ((i + j * 5) % 7))
      return {
        model,
        input: weight * 51,
        output: weight * 18,
        cacheRead: weight * 125,
        cacheWrite: weight * 32,
      }
    })
    const activity = {}
    for (let j = 0; j < messages; j++) {
      const hour = [9, 10, 11, 14, 15, 16, 20, 21, 22][(i + j * j) % 9]
      const slot = midnight + (hour + (i % 3) - 1) * 3600000
      activity[slot] = (activity[slot] ?? 0) + 1
    }
    return {
      sessions: [i, i + 1],
      messages: activity,
      tools: messages * (2 + (i % 4)),
      durationMs: messages * 125000,
      models,
    }
  }
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: () => 1,
    async invoke(command, args) {
      switch (command) {
        case 'launch_args':
          return { mode: 'global', cwd: 'D:\\Mock' }
        case 'default_workspace':
          return 'C:\\Users\\Mock\\.ccg\\default-workspace'
        case 'list_sessions':
        case 'take_launches':
          return []
        case 'start_landing_cli':
          return info.path
        case 'cli_info':
          return info
        case 'check_cli_update':
          return info.version
        case 'check_ccg_update':
          return { available: false, latest: '0.0.0' }
        case 'claude_options':
          return { ...options }
        case 'set_claude_option': {
          const { key, value, expected } = args
          fixture.writes.push(args)
          if ((options[key] ?? null) !== expected) throw 'conflict'
          if (fixture.readOnly) throw 'write_failed'
          if (value === null) delete options[key]
          else options[key] = value
          return { ...options }
        }
        case 'claude_usage':
          fixture.scans.push(args.days)
          if (fixture.unreadable) throw 'usage_unavailable'
          return { partial: false, days: Array.from({ length: 90 }, (_, i) => day(i, args.days[i])) }
      }
    },
  }
}

async function run(browser, base, locale, colorScheme) {
  const wide = { width: 1200, height: 1200 }
  const page = await browser.newPage({ locale, colorScheme, viewport: wide, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(9000)
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(desktop)
  await page.goto(base, { timeout: 45000 })
  const fixture = () => page.evaluate(() => window.fixture)
  const capture = async (name) => {
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(1, 1)
    await page.screenshot({ path: '.qa/claude-' + locale + '-' + name + '.png', animations: 'disabled' })
    const overflow = await page
      .locator('.settings-scroll, .settings-list, .usage')
      .evaluateAll((rows) =>
        rows.filter((r) => r.scrollWidth > r.clientWidth + 1).map((r) => r.outerHTML.slice(0, 95)),
      )
    assert.deepEqual(overflow, [], name + ' overflow')
  }
  await page.locator('.landing').waitFor()
  await page.keyboard.press('Control+,')
  const filter = page.locator('.settings nav .filter input')
  const settings = page.locator('.settings')
  const naming = settings.getByRole('switch', { name: /自动生成会话标题|Generate chat titles/ })
  const sound = settings.getByRole('switch', { name: /通知声音|Notification sound/ })
  const otherChats = settings.getByRole('switch', {
    name: /前台接收其他会话通知|Other chats while CCG is in focus/,
  })
  const preview = settings.getByRole('switch', { name: /显示通知预览|Show notification previews/ })
  const notify = settings.getByRole('switch', { name: /系统通知|System notifications/ })
  const markers = settings.getByRole('group', { name: /时间分隔|Time markers/ })
  await naming.waitFor()
  assert.equal(await settings.locator('[data-page=terminal]').count(), 0)
  assert.ok((await naming.isChecked()) && (await sound.isChecked()) && (await preview.isChecked()))
  assert.ok(await otherChats.isChecked())
  assert.equal(await markers.getByRole('button').nth(1).getAttribute('aria-pressed'), 'true')
  await capture('general')
  await markers.getByRole('button').last().click()
  await naming.click()
  await preview.click()
  await otherChats.click()
  await sound.click()
  await notify.click()
  await sound.waitFor({ state: 'hidden' })
  assert.ok(!(await otherChats.isVisible()))
  await notify.click()
  await sound.waitFor()
  assert.ok(!(await sound.isChecked()) && !(await preview.isChecked()))
  await page.reload()
  await page.locator('.landing').waitFor()
  await page.keyboard.press('Control+,')
  await naming.waitFor()
  assert.ok(!(await naming.isChecked()) && !(await sound.isChecked()) && !(await preview.isChecked()))
  assert.ok(!(await otherChats.isChecked()))
  assert.equal(await markers.getByRole('button').last().getAttribute('aria-pressed'), 'true')
  await filter.fill(locale === 'zh-CN' ? '自动压缩上下文' : 'Auto-compact context')
  await filter.press('Enter')
  const language = page.locator('[data-option=language] [role=combobox]')
  const compact = page.locator('[data-option=autoCompactEnabled]')
  const toggle = compact.getByRole('switch')
  await language.waitFor()
  assert.equal((await fixture()).writes.length, 0)
  assert.equal((await fixture()).scans.length, 0)
  await capture('preferences')
  assert.ok(await language.locator('.ellipsis').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await language.click()
  await page.getByRole('option', { name: '简体中文' }).click()
  assert.equal((await fixture()).options.language, 'Simplified Chinese')
  assert.deepEqual(
    await settings.locator('[data-option]').evaluateAll((rows) => rows.map((row) => row.dataset.option)),
    ['language', 'outputStyle', 'autoCompactEnabled', 'enableWorkflows', 'powerShellTool'],
  )
  const style = page.locator('[data-option=outputStyle]')
  assert.equal(await style.locator('.settings-note').count(), 0)
  await style.getByRole('combobox').click()
  assert.equal(await style.locator('[role=option] .hint').count(), 7)
  await capture('style-menu')
  const concise = locale === 'zh-CN' ? '精简' : 'Concise'
  assert.deepEqual(
    await style.locator('[role=option] .option-copy .ellipsis').allTextContents(),
    locale === 'zh-CN'
      ? ['默认', '精简', 'CCG 精简', '主动推进', '解释', '学习', '自定义…']
      : ['Default', 'Concise', 'CCG Concise', 'Proactive', 'Explanatory', 'Learning', 'Custom…'],
  )
  await style.getByRole('option', { name: concise, exact: true }).click()
  assert.equal((await fixture()).options.outputStyle, 'Concise')
  assert.equal((await style.getByRole('combobox').innerText()).trim(), concise)
  await style.getByRole('combobox').click()
  const ccg = locale === 'zh-CN' ? 'CCG 精简' : 'CCG Concise'
  await style.getByRole('option', { name: ccg, exact: true }).click()
  assert.equal((await style.getByRole('combobox').innerText()).trim(), ccg)
  assert.equal((await fixture()).options.outputStyle, 'CCG Concise')
  await capture('concise')
  await style.getByRole('combobox').click()
  await style.getByRole('option', { name: /Custom|自定义/ }).click()
  const input = style.getByRole('textbox')
  await input.fill('   ')
  assert.ok(await style.locator('button.apply').isDisabled())
  await input.fill('My style')
  await input.press('Enter')
  assert.equal((await fixture()).options.outputStyle, 'My style')
  const workflow = settings.locator('[data-option=enableWorkflows]')
  await workflow.getByRole('combobox').click()
  await workflow.getByRole('option', { name: /^(Off|关闭)$/ }).click()
  assert.equal((await fixture()).options.enableWorkflows, false)
  await workflow.getByRole('combobox').click()
  await workflow.getByRole('option', { name: /^(Plan default|跟随套餐)$/ }).click()
  assert.ok(!('enableWorkflows' in (await fixture()).options))
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await toggle.click()
  assert.equal((await fixture()).options.autoCompactEnabled, false)
  await compact.hover()
  await compact.locator('.reset-option').click()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  assert.ok(!('autoCompactEnabled' in (await fixture()).options))
  const shell = settings.locator('[data-option=powerShellTool]')
  const mode = shell.getByRole('group', { name: /PowerShell/ })
  const auto = mode.getByRole('button', { name: /^(默认|Auto)$/ })
  const on = mode.getByRole('button', { name: /^(开启|On)$/ })
  const off = mode.getByRole('button', { name: /^(关闭|Off)$/ })
  assert.equal(await auto.getAttribute('aria-pressed'), 'true')
  await on.click()
  assert.equal((await fixture()).options.powerShellTool, true)
  await settings.locator('[data-page=general]').click()
  await filter.fill(locale === 'zh-CN' ? 'PowerShell' : 'pwsh')
  await filter.press('Enter')
  assert.equal(await on.getAttribute('aria-pressed'), 'true')
  await off.press('Space')
  assert.equal(await off.getAttribute('aria-pressed'), 'true')
  await auto.click()
  assert.ok(!('powerShellTool' in (await fixture()).options))
  assert.deepEqual((await fixture()).writes.slice(-3), [
    { key: 'powerShellTool', value: true, expected: null },
    { key: 'powerShellTool', value: false, expected: true },
    { key: 'powerShellTool', value: null, expected: false },
  ])
  const refresh = settings.getByRole('button', { name: /重新读取设置|Reload settings/ })
  await page.evaluate(() => (window.fixture.options.powerShellTool = false))
  await on.click()
  await shell
    .getByRole('alert')
    .filter({ hasText: /别处|elsewhere/ })
    .waitFor()
  assert.equal((await fixture()).options.powerShellTool, false)
  await refresh.click()
  assert.equal(await off.getAttribute('aria-pressed'), 'true')
  await page.evaluate(() => (window.fixture.options.powerShellTool = null))
  await refresh.click()
  await shell
    .getByRole('alert')
    .filter({ hasText: /settings\.json/ })
    .waitFor()
  assert.equal(await mode.count(), 0)
  assert.ok(await toggle.isEnabled())
  await page.evaluate(() => (window.fixture.options.powerShellTool = true))
  await refresh.click()
  assert.equal(await on.getAttribute('aria-pressed'), 'true')
  await page.evaluate(() => (window.fixture.readOnly = true))
  await toggle.click()
  await page.getByRole('alert').waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await page.evaluate(() => (window.fixture.readOnly = false))
  await page.evaluate(() => (window.fixture.options.autoCompactEnabled = false))
  await toggle.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /别处|elsewhere/ })
    .waitFor()
  await refresh.click()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await filter.fill(locale === 'zh-CN' ? '消息发送时段' : 'Messages by hour')
  await filter.press('Enter')
  const usage = page.locator('.settings-scroll')
  const metrics = usage.locator('.metrics button')
  const plot = usage.locator('.plot')
  const reload = usage.locator('.reload')
  await plot.waitFor()
  assert.equal(await metrics.count(), 5)
  const [days] = (await fixture()).scans
  assert.equal(days.length, 91)
  assert.ok(days.every((d, i) => Number.isSafeInteger(d) && (!i || d > days[i - 1])))
  assert.ok(
    await page.evaluate(() => window.fixture.scans[0].every((d) => new Date(d).getHours() === 0)),
  )
  await capture('usage')
  const hours = usage.locator('.hours')
  const peak = hours.locator('button.active')
  assert.equal(await hours.locator('button').count(), 7 * 24)
  const firstCell = await hours.locator('button').first().elementHandle()
  await peak.focus()
  const first = await peak.getAttribute('aria-label')
  await page.keyboard.press('ArrowUp')
  if ((await peak.getAttribute('aria-label')) === first) await page.keyboard.press('ArrowDown')
  assert.notEqual(await peak.getAttribute('aria-label'), first)
  await capture('hours')
  assert.equal(await plot.getAttribute('aria-valuemax'), '30')
  await usage.locator('.segments').getByRole('button', { name: /^7/ }).click()
  assert.equal(await plot.getAttribute('aria-valuemax'), '7')
  assert.equal(await metrics.nth(0).getAttribute('title'), '36')
  assert.equal(await metrics.nth(1).getAttribute('title'), '8') // Sessions spanning several days count once.
  await plot.press('Home')
  assert.equal(await plot.getAttribute('aria-valuenow'), '1')
  await plot.press('ArrowRight')
  assert.equal(await plot.getAttribute('aria-valuenow'), '2')
  await plot.press('Escape')
  assert.equal(await plot.getAttribute('aria-valuenow'), '7')
  for (const metric of await metrics.all()) await metric.click()
  assert.equal(await metrics.last().getAttribute('title'), '1h 15m')
  await plot.press('End')
  assert.match(await plot.getAttribute('aria-valuetext'), /14m 35s$/)
  await capture('usage-time')
  await usage.locator('.segments').getByRole('button', { name: /^90/ }).click()
  assert.equal(await plot.getAttribute('aria-valuemax'), '90')
  await usage.locator('.model-line').first().click()
  assert.equal(await usage.locator('.model .breakdown dd').count(), 4)
  await settings.locator('[data-page=keys]').click()
  await plot.waitFor({ state: 'hidden' })
  assert.equal(await reload.count(), 0)
  assert.equal(await settings.getByRole('heading', { level: 1 }).count(), 1)
  await settings.locator('[data-page=usage]').click()
  await plot.waitFor()
  assert.equal(await plot.getAttribute('aria-valuemax'), '90')
  assert.equal(await metrics.last().getAttribute('aria-pressed'), 'true')
  assert.equal(await firstCell.evaluate((cell) => cell.isConnected), true)
  assert.equal(await usage.locator('.model .breakdown dd').count(), 4)
  assert.equal((await fixture()).scans.length, 1)
  await page.setViewportSize({ width: 390, height: 690 })
  await capture('usage-narrow')
  await page.evaluate(() => (window.fixture.unreadable = true))
  await reload.click()
  await page.getByRole('alert').waitFor()
  await page.evaluate(() => Object.assign(window.fixture, { unreadable: false, empty: true }))
  await reload.click()
  await page.getByRole('alert').waitFor({ state: 'hidden' })
  await usage.locator('.empty').waitFor()
  await capture('empty')
  await page.evaluate(() => (window.fixture.empty = false))
  await reload.click()
  await plot.waitFor()
  assert.equal((await fixture()).scans.length, 4)
  await page.evaluate(
    () => (window.fixture.options.outputStyle = 'long-custom-response-style-name-for-a-small-screen'),
  )
  await page.locator('.settings [data-page=preferences]').click()
  await language.waitFor()
  assert.match(await language.innerText(), /简体中文/)
  assert.equal(await on.getAttribute('aria-pressed'), 'true')
  assert.ok(await mode.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await capture('preferences-narrow')
  await page.locator('.settings [data-page=general]').click()
  await naming.waitFor()
  await capture('general-narrow')
  assert.deepEqual(errors, [])
  await page.close()
  console.log(locale, colorScheme, 'Claude preferences and usage passed')
}

const server = await createServer({
  cacheDir: '.qa/claude-settings-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  await run(browser, server.resolvedUrls.local[0], 'zh-CN', 'light')
  await run(browser, server.resolvedUrls.local[0], 'en-US', 'dark')
} finally {
  await browser?.close()
  await server.close()
}
