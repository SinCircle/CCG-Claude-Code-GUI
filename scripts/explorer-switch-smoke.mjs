// After npm run build: node scripts/explorer-switch-smoke.mjs
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

// Run only in a fresh browser. The mock holds each request until its pending
// layout has been measured. A failed write can be followed by a verification read.
function mockMenu(initial) {
  let enabled = initial
  let firstRead = true
  window.__TAURI_INTERNALS__ = {
    async invoke(command, args) {
      if (command === 'cli_info') return { version: '2.1.353', path: 'claude.exe' }
      if (command === 'explorer_menu' && !firstRead) return enabled
      if (!['explorer_menu', 'set_explorer_menu'].includes(command)) throw Error(command)
      firstRead = false
      await new Promise((resolve, reject) => {
        window.reply = (ok) => {
          delete window.reply
          if (ok) resolve()
          else reject(Error('Mock write failed'))
        }
      })
      if (command === 'set_explorer_menu') enabled = args.enabled
      return enabled
    },
  }
}

async function check(page, zh) {
  page.setDefaultTimeout(5000)
  await page.goto(server.resolvedUrls.local[0])
  await page.evaluate(mockMenu, zh)
  await page.keyboard.press('Control+,')
  const toggle = page.getByRole('switch', { name: zh ? '资源管理器右键菜单' : 'Explorer context menu' })
  const track = toggle.locator('.switch-track')
  const bounds = async () => [await toggle.boundingBox(), await track.boundingBox()]
  await track.waitFor()
  await page
    .locator('dialog[open]')
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  const original = await bounds()
  const [button, pill] = original
  assert.deepEqual([button.width, button.height, pill.width, pill.height], [36, 32, 32, 18])
  assert.equal(button.y + 16, pill.y + 9)
  assert.ok(Math.abs(button.x + 18 - pill.x - 16) <= 2)
  const row = await page.locator('.explorer-menu').boundingBox()
  assert.ok(Math.abs(row.y + row.height / 2 - pill.y - 9) < 1)
  assert.ok(Math.abs(row.x + row.width - pill.x - pill.width) <= 2)

  async function finish(expected, ok = true) {
    await page.waitForFunction(() => !!window.reply)
    assert.ok(await toggle.isDisabled())
    assert.deepEqual(await bounds(), original)
    await page.evaluate((success) => window.reply(success), ok)
    await page
      .locator('.menu-switch:enabled[aria-disabled="false"][aria-checked="' + expected + '"]')
      .waitFor()
    assert.deepEqual(await bounds(), original)
  }
  await finish(zh)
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
  await finish(zh, false)
  const status = page.locator('#explorer-status')
  assert.ok((await status.textContent()).trim())
  await page.waitForTimeout(260) // Respect the switch's double-click guard.
  await toggle.press('Enter')
  await finish(!zh)
  assert.equal((await status.textContent()).trim(), '')
  console.log(zh ? 'zh light' : 'en dark', 'Explorer switch passed')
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
