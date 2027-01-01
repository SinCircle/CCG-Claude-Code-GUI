// After npm run build: node scripts/explorer-switch-smoke.mjs
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

// Hold each explicit write until the pending layout has been measured.
function mockMenu() {
  window.menuCalls = []
  window.openedLinks = []
  window.__TAURI_INTERNALS__ = {
    async invoke(command, args) {
      if (command === 'cli_info') return { version: '2.1.353', path: 'claude.exe', channel: 'latest' }
      if (command === 'check_cli_update') return '2.1.353'
      if (command === 'open_link') return void window.openedLinks.push(args.url)
      if (command.endsWith('explorer_menu')) window.menuCalls.push({ command, args })
      if (command !== 'set_explorer_menu') throw Error(command)
      await new Promise((resolve, reject) => {
        window.reply = (ok) => {
          delete window.reply
          if (ok) resolve()
          else reject(Error('Mock write failed'))
        }
      })
      return args.enabled
    },
  }
}

async function check(page, zh) {
  page.setDefaultTimeout(5000)
  await page.goto(server.resolvedUrls.local[0])
  if (!zh) {
    await page.evaluate(() => localStorage.setItem('cf:explorerMenu', '1'))
    await page.reload()
  }
  await page.evaluate(mockMenu)
  const settings = page.locator('.settings')
  async function openSettings() {
    await page.keyboard.press('Control+,')
    await settings.locator('[data-page="general"][aria-current="page"]').waitFor()
    await settings
      .locator('h1')
      .filter({ hasText: zh ? '通用' : 'General' })
      .waitFor()
    await settings.evaluate(async (root) => {
      await document.fonts.ready
      const section = root.querySelector('.settings-scroll > section')
      await Promise.all([root, section].flatMap((n) => n.getAnimations().map((a) => a.finished)))
    })
  }
  await openSettings()
  const explorer = settings.locator('.explorer-menu')
  const toggle = explorer.getByRole('switch', {
    name: zh ? '资源管理器右键菜单' : 'Explorer context menu',
  })
  const track = toggle.locator('.switch-track')
  const bounds = async () => [await toggle.boundingBox(), await track.boundingBox()]
  await track.waitFor()
  assert.ok(await toggle.isEnabled())
  assert.equal(await toggle.isChecked(), !zh)
  assert.deepEqual(await page.evaluate(() => window.menuCalls), [])
  // Bring the entire switch into view before hover can scroll a narrow window.
  await toggle.scrollIntoViewIfNeeded()
  const original = await bounds()
  const [button, pill] = original
  assert.deepEqual([button.width, button.height, pill.width, pill.height], [36, 32, 32, 18])
  assert.equal(button.y + 16, pill.y + 9)
  assert.ok(Math.abs(button.x + 18 - pill.x - 16) <= 2)
  const row = await explorer.boundingBox()
  assert.ok(Math.abs(row.y + row.height / 2 - pill.y - 9) < 1)
  assert.ok(Math.abs(row.x + row.width - pill.x - pill.width) <= 2)

  async function finish(expected, ok = true) {
    await page.waitForFunction(() => !!window.reply)
    assert.ok(await toggle.isDisabled())
    assert.deepEqual(await bounds(), original)
    await page.evaluate((success) => window.reply(success), ok)
    await explorer
      .locator('.menu-switch:enabled[aria-disabled="false"][aria-checked="' + expected + '"]')
      .waitFor()
    assert.deepEqual(await bounds(), original)
  }
  await settings.locator('h1').click()
  await page.mouse.move(0, 0)
  await page.screenshot({
    path: zh ? '.qa/explorer-setting.png' : '.qa/explorer-setting-dark.png',
    animations: 'disabled',
  })
  await toggle.hover()
  const background = await toggle.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((a) => a.finished))
    return getComputedStyle(el).backgroundColor
  })
  assert.equal(background, 'rgba(0, 0, 0, 0)')
  await page.mouse.move(0, 0)
  await settings.locator('.default-project button').last().focus()
  await page.keyboard.press('Tab')
  assert.ok(await toggle.evaluate((el) => el.matches(':focus-visible')))
  await page.keyboard.press('Space')
  await finish(!zh, false)
  assert.equal(await page.evaluate(() => localStorage.getItem('cf:explorerMenu')), zh ? null : '1')
  const status = explorer.locator('#explorer-status')
  assert.ok((await status.textContent()).trim())
  await page.waitForTimeout(260) // Respect the switch's double-click guard.
  await toggle.press('Enter')
  await finish(zh)
  assert.equal((await status.textContent()).trim(), '')
  const write = { command: 'set_explorer_menu', args: { enabled: zh, chinese: zh } }
  assert.deepEqual(await page.evaluate(() => window.menuCalls), [write, write])
  assert.equal(await page.evaluate(() => localStorage.getItem('cf:explorerMenu')), zh ? '1' : '0')
  await page.reload()
  await page.evaluate(mockMenu)
  await openSettings()
  await track.waitFor()
  assert.ok(await toggle.isEnabled())
  assert.equal(await toggle.isChecked(), zh)
  assert.deepEqual(await page.evaluate(() => window.menuCalls), [])
  console.log(zh ? 'zh light' : 'en dark', 'Explorer switch passed')

  const notices = settings.locator('.notifications')
  const notify = notices.getByRole('switch', { name: zh ? '系统通知' : 'System notifications' })
  assert.equal(await notices.locator('button').count(), 1)
  await notices.scrollIntoViewIfNeeded()
  // Collapsing the options can shorten the pane past its scroll position.
  // Sample all four rectangles in one frame, in scroll-content coordinates.
  const measure = () =>
    settings.locator('.settings-scroll').evaluate((pane) => {
      const top = pane.scrollTop
      const rect = (selector) => {
        const { x, y, width, height } = pane.querySelector(selector).getBoundingClientRect()
        return { x, y: y + top, width, height }
      }
      return {
        top,
        max: Math.max(0, pane.scrollHeight - pane.clientHeight),
        boxes: [
          rect('.notifications'),
          rect('.notifications .menu-switch'),
          rect('.explorer-menu .menu-switch'),
          rect('.explorer-menu .switch-track'),
        ],
      }
    })
  const baseline = await measure()
  assert.ok(await notify.isChecked())
  assert.equal(baseline.boxes[1].x, button.x)
  assert.equal(baseline.boxes[0].height, row.height)
  await notify.click()
  assert.ok(!(await notify.isChecked()))
  const options = settings.locator('.notification-options')
  await options.waitFor({ state: 'detached' })
  const closed = await measure()
  assert.deepEqual(closed.boxes, baseline.boxes)
  assert.equal(closed.top, Math.min(baseline.top, closed.max))
  await notify.press('Space')
  assert.ok(await notify.isChecked())
  await options.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished))
  })
  assert.deepEqual((await measure()).boxes, baseline.boxes)
  console.log(zh ? 'zh light' : 'en dark', 'Notification switch passed')

  await settings.locator('[data-page="about"]').click()
  const repo = 'https://github.com/SinCircle/CCG-Claude-Code-GUI'
  const project = settings.getByRole('link', { name: /CCG-Claude-Code-GUI/i })
  const star = settings.getByRole('link', { name: /Star/i })
  const issue = settings.getByRole('link', { name: /Issue/i })
  assert.equal(await project.getAttribute('href'), repo)
  assert.equal(await star.getAttribute('href'), repo)
  const repoRow = settings.locator('.settings-row').filter({ has: page.locator('a.repo') })
  assert.equal(await repoRow.getByRole('link', { name: /Star/i }).count(), 1)
  assert.ok(await repoRow.evaluate((row) => row.scrollWidth <= row.clientWidth))
  const draft = new URL(await issue.getAttribute('href'))
  assert.equal(draft.origin + draft.pathname, repo + '/issues/new')
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.ok(draft.searchParams.get('body')?.includes(version))
  await page.mouse.move(0, 0)
  await page.screenshot({ path: zh ? '.qa/about-zh.png' : '.qa/about-en.png', animations: 'disabled' })
  const before = page.url()
  await page.context().route('https://github.com/**', (route) => route.abort())
  await project.click()
  await star.press('Enter')
  await issue.click()
  assert.equal(page.url(), before)
  assert.deepEqual(await page.evaluate(() => window.openedLinks), [repo, repo, draft.href])
  console.log(zh ? 'zh light' : 'en dark', 'About links passed')

  const changes = settings.locator('details.changelog')
  const heading = changes.locator('summary')
  assert.equal((await heading.textContent()).trim(), zh ? '更新日志' : 'Changelog')
  assert.equal(await changes.locator('.notes').count(), 0)
  await heading.press('Enter')
  const picker = changes.getByRole('combobox')
  const versions = (lang) =>
    [...readFileSync('docs/CHANGELOG' + lang + '.md', 'utf8').matchAll(/^## ([\d.]+) (.+)$/gm)].map(
      ([, number, title]) => ({ number, title }),
    )
  const releases = versions(zh ? '' : '.en')
  assert.deepEqual(
    versions('').map((r) => r.number),
    versions('.en').map((r) => r.number),
  )
  assert.equal(releases[0].number, version)
  const checkRelease = async (index) => {
    assert.equal(await picker.getAttribute('value'), releases[index].number)
    assert.equal(await changes.locator('.heading strong').textContent(), releases[index].title)
    assert.ok((await changes.locator('.notes li').count()) > 0)
    assert.ok(await changes.evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await checkRelease(0)
  await page.screenshot({
    path: zh ? '.qa/changelog-zh.png' : '.qa/changelog-en.png',
    animations: 'disabled',
  })
  await picker.click()
  assert.equal(await changes.getByRole('option').count(), releases.length)
  await picker.press('ArrowDown')
  await picker.press('Enter')
  await checkRelease(1)
  await picker.press('End')
  await picker.press('Enter')
  await checkRelease(releases.length - 1)
  await heading.click()
  await changes.locator('.notes').waitFor({ state: 'detached' })
  await heading.click()
  await checkRelease(0)
  await heading.click()
  console.log(zh ? 'zh light' : 'en dark', releases.length, 'changelog versions passed')

  const licenses = settings.locator('details.notices')
  const summary = licenses.locator('summary')
  assert.equal((await summary.textContent()).trim(), zh ? '第三方许可' : 'Third-party licenses')
  assert.equal(await licenses.locator('pre').count(), 0)
  await summary.click()
  const text = await licenses.locator('pre').textContent()
  assert.ok(text.startsWith('CCG | Third-party software notices'))
  assert.ok(text === readFileSync('dist/THIRD-PARTY-NOTICES.txt', 'utf8'))
  await summary.click()
  await licenses.locator('pre').waitFor({ state: 'hidden' })
  console.log(zh ? 'zh light' : 'en dark', 'Third-party notices passed')
}

mkdirSync('.qa', { recursive: true })
const server = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  browser = await chromium.launch({ channel: 'msedge' })
  for (const zh of [true, false]) {
    const page = await browser.newPage({
      locale: zh ? 'zh-CN' : 'en-US',
      colorScheme: zh ? 'light' : 'dark',
      viewport: { width: zh ? 560 : 500, height: 800 },
      deviceScaleFactor: 1.5,
    })
    await check(page, zh)
  }
} finally {
  await browser?.close()
  await server.close()
}
