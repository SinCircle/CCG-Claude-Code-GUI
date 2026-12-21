// After npm run build: node scripts/explorer-switch-smoke.mjs
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

// Hold each explicit write until the pending layout has been measured.
function mockMenu() {
  window.menuCalls = []
  window.__TAURI_INTERNALS__ = {
    async invoke(command, args) {
      if (command === 'cli_info') return { version: '2.1.353', path: 'claude.exe', channel: 'latest' }
      if (command === 'check_cli_update') return '2.1.353'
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
  await page.keyboard.press('Control+,')
  const explorer = page.locator('.explorer-menu')
  const toggle = explorer.getByRole('switch', {
    name: zh ? '资源管理器右键菜单' : 'Explorer context menu',
  })
  const track = toggle.locator('.switch-track')
  const bounds = async () => [await toggle.boundingBox(), await track.boundingBox()]
  await track.waitFor()
  assert.ok(await toggle.isEnabled())
  assert.equal(await toggle.isChecked(), !zh)
  assert.deepEqual(await page.evaluate(() => window.menuCalls), [])
  await page
    .locator('dialog[open]')
    .evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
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
  await page.locator('dialog h2').click()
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
  await page.locator('.settings .seg button').last().focus()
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
  await page.keyboard.press('Control+,')
  await track.waitFor()
  assert.ok(await toggle.isEnabled())
  assert.equal(await toggle.isChecked(), zh)
  assert.deepEqual(await page.evaluate(() => window.menuCalls), [])
  await page
    .locator('dialog[open]')
    .evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  console.log(zh ? 'zh light' : 'en dark', 'Explorer switch passed')

  const notices = page.locator('.notifications')
  const notify = notices.getByRole('switch', { name: zh ? '系统通知' : 'System notifications' })
  assert.equal(await notices.locator('button').count(), 1)
  const baseline = [await notices.boundingBox(), await notify.boundingBox()]
  assert.ok(await notify.isChecked())
  assert.equal(baseline[1].x, button.x)
  assert.equal(baseline[0].height, row.height)
  await notify.click()
  assert.ok(!(await notify.isChecked()))
  assert.deepEqual([await notices.boundingBox(), await notify.boundingBox()], baseline)
  await notify.press('Space')
  assert.ok(await notify.isChecked())
  assert.deepEqual([await notices.boundingBox(), await notify.boundingBox()], baseline)
  assert.deepEqual(await bounds(), original)
  console.log(zh ? 'zh light' : 'en dark', 'Notification switch passed')

  const licenses = page.locator('.settings details.notices')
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
