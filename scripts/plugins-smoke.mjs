// Headless settings workflow. Native command/registry coverage lives in bridge/plugins/tests.rs.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const out = '.qa/plugins'
await mkdir(out, { recursive: true })
const server = await createServer({
  cacheDir: out + '/vite',
  server: { host: '127.0.0.1', port: 53618, strictPort: false, hmr: false, watch: null },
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
    app.control = async (request) => {
      if (request.subtype === 'reload_plugins')
        return { commands: [{ name: 'new-command' }], agents: [], mcpServers: [], error_count: 0 }
      return {}
    }
    const installed = [
      {
        id: 'token-chart@example',
        version: '1.2.0',
        enabled: true,
        isMod: true,
        scope: 'user',
        description: '在终端里显示每轮对话的 token 用量。',
      },
      {
        id: 'project-review@team',
        scope: 'project',
        version: '3.4.1',
        updateVersion: '3.5.0',
        enabled: false,
        description: '代码评审与项目约定检查。',
      },
      {
        id: 'base-tools@company',
        scope: 'managed',
        version: '2.0.7',
        enabled: true,
        description: 'Shared organization tools.',
      },
      {
        id: 'cc-plugin-agents-md@builtin',
        displayName: 'AGENTS.md',
        scope: 'user',
        enabled: true,
        version: 'unknown',
        summary: 'AGENTS.md as project instructions',
        description: 'AGENTS.md as project instructions',
      },
    ]
    for (const [id, version, description] of [
      [
        'chrome-devtools-mcp',
        '1.11.0',
        'Reliable automation, in-depth debugging, and performance analysis in Chrome using Chrome DevTools and Puppeteer',
      ],
      [
        'claude-md-management',
        '1.0.0',
        'Tools to audit project instructions and capture lessons in project memory.',
      ],
      [
        'math-olympiad',
        'a7ba5b93db0c',
        'Solve competition math problems. Strict verifiers check every solution.',
      ],
      ['an-extremely-long-plugin-name-that-needs-to-wrap-in-a-small-window', 'unknown', 'x'.repeat(240)],
    ])
      installed.push({
        id: id + '@claude-plugins-official',
        scope: 'user',
        enabled: true,
        version,
        description,
      })
    const markets = [
      { name: 'example', source: 'owner/example' },
      { name: 'team', source: 'D:/Mock Project/team-marketplace' },
    ]
    const catalog = Array.from({ length: 7700 }, (_, i) => ({
      id: 'formatter-' + (i + 1) + '@example',
      description: 'Formatting helpers for project files and snippets.',
      source: 'https://example.org/formatter',
      version: '1.2.0',
    }))
    window.requests = []
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, { cwd, request } = {}) => {
        if (command !== 'plugin_request') return
        window.requests.push({ cwd, ...request })
        const { action, target, scope } = request
        if (action === 'preview')
          return installed
            .filter((p) => !p.id.endsWith('@builtin'))
            .map(({ id, scope, version }) => ({ id, scope, version }))
        if (action === 'list') {
          if (!window.listReady)
            await new Promise((resolve) => {
              window.finishList = () => {
                window.listReady = true
                resolve()
              }
            })
          return structuredClone(installed)
        }
        if (action === 'markets') return structuredClone(markets)
        if (action === 'catalog') return structuredClone(catalog)
        if (target === 'bad@fail') throw 'command_required'
        if (action === 'install')
          installed.unshift({ id: target, enabled: true, scope, version: '1.2.0' })
        if (action === 'addMarket') markets.push({ name: 'new-market', source: target, scope })
        if (action === 'removeMarket')
          markets.splice(
            markets.findIndex((m) => m.name === target),
            1,
          )
        const item = installed.find((i) => i.id === target && i.scope === scope)
        if (action === 'enable' || action === 'disable') item.enabled = action === 'enable'
        if (action === 'uninstall') installed.splice(installed.indexOf(item), 1)
        if (action === 'update') {
          if (!item.updateVersion) throw 'unexpected update'
          item.version = item.updateVersion
          delete item.updateVersion
        }
        return { current: false }
      },
    }
    app.show('settings', 'plugins')
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const root = page.locator('[data-section=plugins]')
  const row = (text) => root.locator('.settings-row').filter({ hasText: text })
  const snap = async (name) => {
    await page.waitForTimeout(330)
    await page.screenshot({ path: out + '/' + name + '.png' })
    const overflow = await root.evaluate((el) =>
      [...el.querySelectorAll('.settings-row,.settings-toolbar,.settings-list,.page-heading')]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.className),
    )
    assert.deepEqual(overflow, [])
  }
  const modal = page.locator('dialog[open]')
  const confirm = async () => {
    await modal.locator('.primary').click()
    await modal.waitFor({ state: 'hidden' })
  }
  const requests = () => page.evaluate(() => window.requests)
  await row('token-chart').waitFor()
  const updates = root.locator('button[aria-label^="更新插件"]')
  assert.equal(await updates.count(), 0)
  assert.equal(await root.getByRole('switch').count(), 0)
  await page.evaluate(() => window.finishList())
  await row('AGENTS.md').waitFor()
  assert.deepEqual((await requests()).map((r) => r.action).sort(), ['list', 'preview'])
  assert.equal(await row('AGENTS.md').getByRole('switch').count(), 1)
  assert.equal(await row('base-tools').getByRole('switch').count(), 0)
  assert.equal(await updates.count(), 1)
  assert.equal(await updates.first().getAttribute('title'), '更新到 3.5.0')
  assert.equal(await root.locator('.details').count(), 0)
  assert.equal(await root.getByText(/Reliable automation/).count(), 0)
  assert.equal(await root.getByText(/a7ba5b93db0c/).count(), 0)
  await snap('installed')
  const project = row('project-review')
  const uninstall = root.locator('button[aria-label^="卸载插件"]')
  const spacing = async () => {
    const arrow = await updates.locator('svg').boundingBox()
    const toggle = await project.locator('.switch-track').boundingBox()
    assert.ok(Math.abs(arrow.y + arrow.height / 2 - toggle.y - toggle.height / 2) < 1)
    const gap = toggle.x - arrow.x - arrow.width
    assert.ok(gap >= 4 && gap <= 13, 'arrow-to-switch gap: ' + gap)
    return arrow.x
  }
  await project.hover()
  assert.equal(await uninstall.count(), 0)
  const x = await spacing()
  await project.locator('.plugin-name').click()
  assert.equal(await uninstall.count(), 1)
  assert.equal(await project.locator('.details .remove').count(), 1)
  assert.equal(await spacing(), x)
  await project.getByText(/3.4.1 → 3.5.0/).waitFor()
  await snap('update')
  await project.locator('.plugin-name').click()
  assert.equal(await uninstall.count(), 0)
  assert.equal(await spacing(), x)
  const disclosure = row('chrome-devtools-mcp').locator('.plugin-name')
  await disclosure.click()
  await root.getByText(/Reliable automation/).waitFor()
  await snap('details')
  await disclosure.press('Space')
  await root.locator('.filter input').fill('automation')
  assert.equal(await root.locator('.plugin-row').count(), 1)
  await root.locator('.filter input').fill('')
  const toggle = row('token-chart').getByRole('switch')
  await toggle.click()
  await row('token-chart').locator('[aria-checked=false]').waitFor()
  await toggle.click()
  await row('token-chart').locator('[aria-checked=true]').waitFor()
  await page.evaluate(() => (window.app.busy = true))
  assert.ok(await button('重新加载').isDisabled())
  await page.evaluate(() => (window.app.busy = false))
  await button('重新加载').click()
  await button('重新加载').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.app.caps.commands[0].name), 'new-command')
  await button('更新插件 · project-review@team').click()
  await page.getByText('已更新', { exact: true }).waitFor()
  await updates.waitFor({ state: 'detached' })
  await button('发现').click()
  await row('formatter-1').first().waitFor()
  assert.equal(await root.locator('.plugin-row').count(), 36)
  await root.locator('.filter input').fill('formatter-7699')
  await row('formatter-7699').getByRole('button', { name: '安装', exact: true }).click()
  await button('仅本地').click()
  await snap('install')
  await confirm()
  await button('已安装').click()
  await row('formatter-7699').waitFor()
  await row('formatter-7699').locator('.plugin-name').click()
  await button('卸载插件 · formatter-7699@example').click()
  await button('取消').click()
  await modal.waitFor({ state: 'hidden' })
  assert.ok(!(await requests()).some((r) => r.action === 'uninstall'))
  await button('卸载插件 · formatter-7699@example').click()
  await confirm()
  await row('formatter-7699').waitFor({ state: 'hidden' })
  await button('插件市场').click()
  await button('添加市场').click()
  await modal.locator('input').fill('owner/new-market')
  await button('项目').click()
  await confirm()
  await row('new-market').waitFor()
  await button('更新市场 · new-market').click()
  await row('new-market').hover()
  await button('移除市场 · new-market').click()
  await modal.getByText(/删除其配置/).waitFor()
  assert.equal(await button('项目').getAttribute('aria-pressed'), 'true')
  await confirm()
  await row('new-market').waitFor({ state: 'hidden' })
  await button('已安装').click()
  await button('安装插件').click()
  await modal.locator('input').fill('bad@fail')
  await modal.locator('.primary').click()
  await modal.getByText(/安装命令/).waitFor()
  await button('取消').click()
  await modal.waitFor({ state: 'hidden' })
  const before = (await requests()).length
  await button('发现').click()
  await row('formatter-1').first().waitFor()
  await button('已安装').click()
  await row('token-chart').waitFor()
  await button('发现').click()
  await row('formatter-1').first().waitFor()
  await button('已安装').click()
  await row('token-chart').waitFor()
  assert.deepEqual(
    (await requests()).slice(before).map((r) => r.action),
    ['catalog'],
  )
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 500, height: 780 })
  await row('an-extremely').locator('.plugin-name').click()
  await snap('narrow-dark')
  await row('an-extremely').locator('.plugin-name').click()
  await page.emulateMedia({ colorScheme: 'light' })
  for (const lang of ['en', 'zh']) {
    await page.evaluate((lang) => window.app.setLang(lang), lang)
    for (const width of [500, 735, 960]) {
      await page.setViewportSize({ width, height: 780 })
      await snap(lang + width)
    }
  }
  const log = await requests()
  assert.ok(log.every((x) => x.cwd === 'D:/Mock Project'))
  for (const [action, scope] of [
    ['enable', 'user'],
    ['disable', 'user'],
    ['update', 'project'],
    ['install', 'local'],
    ['uninstall', 'local'],
    ['addMarket', 'project'],
    ['removeMarket', 'project'],
  ]) {
    assert.ok(
      log.some((r) => r.action === action && r.scope === scope),
      action,
    )
  }
  await page.evaluate(() => {
    window.app.panel = ''
    window.app.view = 'history'
  })
  await root.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.app.show('settings', 'plugins'))
  await button('安装插件').click()
  assert.equal(await modal.getByRole('group').count(), 0)
  assert.equal((await requests()).at(-1).cwd, '')
  assert.deepEqual(errors, [])
  console.log(
    'Plugins, mods, marketplace management, scopes, loading, errors, reload and narrow layouts passed',
  )
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0]
  await page?.screenshot({ path: out + '/failure.png' })
  throw error
} finally {
  await browser?.close()
  await server.close()
}
