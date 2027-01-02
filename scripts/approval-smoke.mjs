// Headless, simulated control requests only. No CLI connection or tool execution.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/approval-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 920, height: 720 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.clock.install()
  await page.goto(base, { timeout: 60000 })
  page.setDefaultTimeout(10000)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = (window.app = ui.app)
    app.view = 'chat'
    app.historyOpen = false
    app.status = 'ready'
    app.setLang('zh')
    app.manageCli = async () => {}
    window.sent = []
    app.send = async (message) => window.sent.push(message.response)
    window.issue = (id, name) => {
      const input =
        name === 'AskUserQuestion'
          ? {
              questions: [
                { question: '选择目录', options: [{ label: '当前目录' }, { label: '其他目录' }] },
              ],
            }
          : name === 'ExitPlanMode'
            ? { plan: '检查项目文件' }
            : { command: 'echo test' }
      app.consume({
        type: 'control_request',
        request_id: id,
        request: { subtype: 'can_use_tool', tool_name: name, input },
      })
    }
  })
  const issue = (id, tool) => page.evaluate(([id, name]) => window.issue(id, name), [id, tool])
  const responses = () => page.evaluate(() => window.sent)
  const dock = page.locator('.dock section:has(.decline), section:has(> .actions .decline)').last()
  const counter = dock.locator('.decline [role=timer]')
  await issue('permission', 'Bash')
  await counter.waitFor()
  const before = await dock.locator('.decline').boundingBox()
  assert.match(await counter.innerText(), /^1(20|19)s$/)
  await issue('question', 'AskUserQuestion')
  await page.clock.fastForward(118000)
  assert.equal((await responses()).length, 0)
  assert.match(await counter.innerText(), /^[12]s$/)
  assert.deepEqual(await dock.locator('.decline').boundingBox(), before)
  await page.clock.fastForward(2100)
  await dock
    .locator('.decline')
    .filter({ hasText: /跳过\s+1(20|19)s/ })
    .waitFor()
  const [denial] = await responses()
  assert.equal(denial.request_id, 'permission')
  assert.equal(denial.response.behavior, 'deny')
  assert.match(denial.response.message, /120s/)
  await dock.getByText('当前目录').click()
  assert.equal(await counter.count(), 0)
  await page.clock.fastForward(180000)
  assert.equal((await responses()).length, 1)
  await dock.locator('.primary').click()
  const answer = (await responses())[1]
  assert.equal(answer.request_id, 'question')
  assert.equal(answer.response.updatedInput.answers.选择目录, '当前目录')
  await issue('plan', 'ExitPlanMode')
  await counter.waitFor()
  await page.setViewportSize({ width: 390, height: 690 })
  assert.ok(await dock.locator('.heading').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await dock.locator('.reason').fill('正在检查')
  await page.clock.fastForward(180000)
  assert.equal(await counter.count(), 0)
  assert.equal((await responses()).length, 2)
  await dock.locator('.decline').click()
  assert.equal((await responses())[2].response.message, '正在检查')

  await page.setViewportSize({ width: 960, height: 720 })
  await issue('scroll', 'Bash')
  await counter.waitFor()
  await dock.locator('.body').dispatchEvent('wheel', { deltaY: 30 })
  assert.equal(await counter.count(), 0)
  await dock.locator('.primary').click()
  assert.equal((await responses())[3].response.behavior, 'allow')
  await issue('cancel', 'Bash')
  await counter.waitFor()
  await page.evaluate(() => app.consume({ type: 'control_cancel_request', request_id: 'cancel' }))
  await page.clock.fastForward(150000)
  assert.equal((await responses()).length, 4)
  await page.evaluate(() => app.show('settings'))
  const choice = page.getByRole('combobox', { name: '无操作自动拒绝' })
  await choice.click()
  await page.getByRole('option', { name: '关闭', exact: true }).click()
  assert.equal(await page.evaluate(() => localStorage.getItem('cf:approvalTimeout')), '0')
  await page.evaluate(() => (app.panel = ''))
  await issue('off', 'AskUserQuestion')
  await dock.waitFor()
  assert.equal(await counter.count(), 0)
  await page.clock.fastForward(180000)
  assert.equal((await responses()).length, 4)
  await page.evaluate(() => app.show('settings'))
  await choice.click()
  await page.getByRole('option', { name: '30 秒', exact: true }).click()
  await page.clock.fastForward(31000)
  assert.equal((await responses()).length, 5)
  const skipped = (await responses())[4]
  assert.equal(skipped.request_id, 'off')
  assert.deepEqual(Object.keys(skipped.response).sort(), ['behavior', 'message'])
  assert.equal(skipped.response.behavior, 'deny')
  assert.match(skipped.response.message, /30s/)
  await page.evaluate(() => (app.panel = ''))
  await issue('manual', 'Bash')
  await counter.waitFor()
  const button = dock.locator('.decline')
  const target = await button.boundingBox()
  await page.mouse.move(target.x + 2, target.y + target.height / 2)
  await page.mouse.down()
  assert.equal(await counter.count(), 0)
  assert.deepEqual(await button.boundingBox(), target)
  await page.mouse.up()
  await page.clock.fastForward(35000)
  const clicks = (await responses()).filter((reply) => reply.request_id === 'manual')
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].response.message, 'User declined this request.')
  assert.deepEqual(errors, [])
  console.log('Permission timeout, queue, Ask, plan, interaction, cancellation and settings OK')
} finally {
  await browser?.close()
  await server.close()
}
