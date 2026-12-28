// Headless UI exercise. Native file edits and plugin discovery have separate Rust tests.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const out = '.qa/hooks'
await mkdir(out, { recursive: true })
const server = await createServer({
  cacheDir: out + '/vite',
  server: { host: '127.0.0.1', port: 53619, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 810 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(7000)
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.goto(base, { timeout: 45000 })
  await page.evaluate(async () => {
    const { app } = (await import('/src/lib/session.svelte.ts')).ui
    window.app = app
    app.status = 'ready'
    app.view = 'chat'
    app.historyOpen = false
    app.cwd = 'D:/Mock Project'
    app.setLang('zh')
    const commands = (command, matcher = '') => [{ matcher, hooks: [{ type: 'command', command }] }]
    const configs = {
      user: {
        revision: '1',
        disabled: null,
        hooks: {
          PreToolUse: [
            {
              matcher: 'Edit|Write',
              hooks: [
                {
                  type: 'command',
                  command: 'node',
                  args: ['lint.js'],
                  statusMessage: '检查改动',
                  timeout: 10,
                  async: true,
                },
              ],
            },
          ],
        },
      },
      project: { revision: '2', disabled: null, hooks: {} },
      local: {
        revision: '3',
        disabled: null,
        hooks: { Stop: [{ hooks: [{ type: 'http', url: 'https://example.com/notify?key=private' }] }] },
      },
    }
    app.managedHooks = { events: ['SessionStart'] }
    window.actions = []
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args = {}) => {
        if (cmd === 'plugin_request') {
          if (args.request.action !== 'hookSources') return []
          if (window.offline) throw 'offline'
          return [
            {
              id: 'review@team',
              enabled: true,
              scope: 'user',
              sources: [
                {
                  file: 'hooks/hooks.json',
                  hooks: { PostToolUse: commands('node format.js', 'Write') },
                  modules: ['./register.js'],
                },
              ],
            },
          ]
        }
        const { scope, change } = args
        if (cmd === 'hook_settings') {
          if (window.invalid === scope) throw 'invalid_settings'
          return structuredClone(configs[scope])
        }
        if (cmd !== 'change_hook') return
        window.actions.push(structuredClone(args))
        const cfg = configs[scope]
        if (window.conflict || cfg.revision !== args.revision) throw 'conflict'
        const { action, index, mode, event, matcher, handler } = change
        if (action === 'policy') cfg.disabled = mode === 'inherit' ? null : mode === 'disable'
        if (index) cfg.hooks[index.event][index.group].hooks.splice(index.handler, 1)
        if (action === 'save') (cfg.hooks[event] ??= []).push({ matcher, hooks: [handler] })
        cfg.revision += '.'
        return structuredClone(cfg)
      },
    }
    app.show('settings', 'hooks')
  })
  const root = page.locator('[data-section=hooks]')
  const modal = page.locator('dialog[open]')
  const button = (name, where = root) => where.getByRole('button', { name, exact: true })
  const row = (text) => root.locator('.settings-row').filter({ hasText: text })
  const changes = () => page.evaluate(() => window.actions)
  const snap = async (name) => {
    await page.waitForTimeout(300)
    await page.screenshot({ path: out + '/' + name + '.png' })
    const overflow = await root.evaluate((el) =>
      [
        ...el.querySelectorAll(
          '.settings-row,.settings-toolbar,.settings-list,.page-heading,.fields,.segments,dialog[open] .body',
        ),
      ]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
    )
    assert.deepEqual(overflow, [], name + ' ' + JSON.stringify(overflow))
  }
  const choice = (name) => page.getByRole('combobox', { name, exact: true })
  const pick = async (name, text) => {
    await choice(name).click()
    await page.getByRole('option', { name: text, exact: true }).click()
  }
  const submit = async () => {
    await modal.locator('.primary').click()
    await modal.waitFor({ state: 'hidden' })
  }
  await row('register.js').waitFor()
  assert.ok(!(await root.innerText()).includes('private'))
  await snap('list')
  assert.equal(await row('SessionStart').getByRole('button').count(), 0)
  await row('SessionStart').getByText('只读').waitFor()
  await button('编辑 PreToolUse · Edit|Write').click()
  await snap('edit')
  await modal.locator('textarea').first().fill('node.exe')
  await page.evaluate(() => (window.conflict = true))
  await button('保存', modal).click()
  await modal
    .getByRole('alert')
    .getByText(/其他程序/)
    .waitFor()
  assert.equal(await modal.locator('textarea').first().inputValue(), 'node.exe')
  await page.evaluate(() => (window.conflict = false))
  await submit()
  assert.deepEqual((await changes()).at(-1).change.handler, {
    type: 'command',
    command: 'node.exe',
    args: ['lint.js'],
    statusMessage: '检查改动',
    timeout: 10,
    async: true,
  })
  await button('新建 Hook').click()
  await button('项目', modal).click()
  assert.equal(await modal.locator('textarea').first().inputValue(), '')
  await choice('触发事件').click()
  await snap('events')
  await page.getByRole('option', { name: 'PostToolUse', exact: true }).click()
  await modal.getByLabel('匹配规则').fill('Edit')
  await pick('触发事件', 'FileChanged')
  assert.equal(await modal.getByLabel('监听文件名').inputValue(), '')
  await pick('触发事件', 'PostToolUse')
  assert.equal(await modal.getByLabel('匹配规则').inputValue(), 'Edit')
  await pick('执行方式', '提示词')
  await modal.locator('textarea').first().fill('检查文件内容 $ARGUMENTS')
  await pick('执行方式', 'HTTP')
  await modal.getByLabel('URL').fill('file:///example')
  await button('保存', modal).click()
  await modal.getByText(/HTTPS 地址/).waitFor()
  await pick('执行方式', '提示词')
  assert.equal(await modal.locator('textarea').first().inputValue(), '检查文件内容 $ARGUMENTS')
  await modal.locator('summary').click()
  await modal.getByLabel('其他参数', { exact: true }).fill('[]')
  await button('保存', modal).click()
  await modal.getByText(/JSON 对象/).waitFor()
  await modal.getByLabel('其他参数', { exact: true }).fill('{"model":"test"}')
  await submit()
  assert.equal((await changes()).at(-1).scope, 'project')
  assert.equal((await changes()).at(-1).change.handler.model, 'test')
  await row('检查文件内容').waitFor()
  await root.locator('.filter input').fill('Edit')
  assert.equal(await root.locator('.settings-row').count(), 2)
  await root.locator('.filter input').fill('')
  await button('项目', root.locator('.hook-bar')).click()
  await pick('项目 Hooks', '停用')
  await root.getByText(/当前设置已停用/).waitFor()
  await pick('项目 Hooks', '启用')
  await pick('项目 Hooks', '继承')
  assert.deepEqual(
    (await changes()).slice(-3).map((x) => x.change.mode),
    ['disable', 'enable', 'inherit'],
  )
  await button('删除 PostToolUse · Edit').click()
  await button('取消', modal).click()
  assert.equal((await changes()).at(-1).change.action, 'policy')
  await button('删除 PostToolUse · Edit').click()
  await submit()
  await root.getByText('此范围还没有 Hook').waitFor()
  assert.equal((await changes()).at(-1).change.action, 'delete')
  await button('全部').click()
  for (const lang of ['en', 'zh']) {
    await page.evaluate((lang) => window.app.setLang(lang), lang)
    for (const width of [735, 500]) {
      await page.setViewportSize({ width, height: 740 })
      await snap(lang + width)
    }
  }
  await button('新建 Hook').click()
  await pick('执行方式', 'MCP 工具')
  await snap('narrow')
  await button('取消', modal).click()
  await page.evaluate(() => {
    window.app.managedHooks = { only: true }
    window.offline = true
    window.invalid = 'local'
  })
  await button('刷新').click()
  await root.getByText(/无法读取插件/).waitFor()
  await root.getByText(/配置文件格式/).waitFor()
  assert.ok(await button('新建 Hook').isDisabled())
  assert.equal(await root.getByRole('button', { name: /^删除/ }).count(), 0)
  await page.evaluate(() => {
    window.app.managedHooks = undefined
    window.offline = false
    window.invalid = null
  })
  await button('刷新').click()
  await row('register.js').waitFor()
  await button('插件').click()
  assert.equal(await root.getByRole('button', { name: /^编辑/ }).count(), 0)
  await button('查看 PostToolUse · Write').click()
  await modal.getByText(/format.js/).waitFor()
  await button('关闭', modal).click()
  await button('管理插件 · review@team').click()
  await page.locator('[data-section=plugins]').waitFor()
  assert.equal(await page.locator('[data-section=plugins] .filter input').inputValue(), 'review@team')
  assert.ok((await changes()).every((a) => a.cwd === 'D:/Mock Project'))
  await page.evaluate(() => {
    window.app.panel = ''
    window.app.view = 'history'
  })
  await page.locator('[data-section=plugins]').waitFor({ state: 'hidden' })
  await page.evaluate(() => window.app.show('settings', 'hooks'))
  await button('新建 Hook').click()
  assert.equal(await modal.getByRole('group', { name: '保存范围' }).count(), 0)
  assert.equal(await button('项目').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    'Hooks: sources, scope, editing, validation, conflicts, inheritance, search, deletion and layouts passed',
  )
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0]
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  await server.close()
}
