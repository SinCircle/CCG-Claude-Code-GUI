// Windows: node scripts/project-model-smoke.mjs
// Each mock CLI has independent applied settings. New processes inherit the
// last selection unless CCG restores the project explicitly at launch.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const a = { cwd: 'D:\\Projects\\Alpha', model: 'provider/alpha', effort: 'high' }
const b = { cwd: 'D:\\Projects\\Beta', model: 'provider/beta', effort: 'low' }

function mockDesktop({ a, b, folders, useDefaults }) {
  const events = {}
  const callbacks = []
  const queue = []
  const live = new Map()
  const models = ['baseline', a.model, b.model].map((value) => ({
    value,
    displayName: value,
    supportsEffort: true,
  }))
  const sessions = [a, b].map(({ cwd }, i) => ({
    id: 'chat' + i,
    title: 'Chat ' + i,
    cwd,
    updated: Date.now(),
  }))
  let defaults = useDefaults
    ? { model: a.model, effort: a.effort }
    : { model: 'baseline', effort: 'medium' }
  const fixture = (window.fixture = {
    starts: 0,
    writes: [],
    launch(cwd) {
      queue.push({ mode: 'new', cwd })
      events['ccg-launch']({})
    },
    applied(cwd) {
      return Array.from(live.values()).find((cli) => cli.cwd === cwd)?.applied
    },
  })
  function reply(generation, request_id, response) {
    const message = { type: 'control_response', response: { request_id, subtype: 'success', response } }
    queueMicrotask(() => events['cli-event']({ payload: { generation, message } }))
  }
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: (fn) => callbacks.push(fn) - 1,
    async invoke(command, args = {}) {
      const { generation, cwd } = args
      switch (command) {
        case 'plugin:event|listen':
          events[args.event] = callbacks[args.handler]
          return args.handler
        case 'window_in_foreground':
        case 'cli_trust':
          return true
        case 'launch_args':
          return { mode: folders ? 'new' : 'global', cwd: a.cwd }
        case 'take_launches':
          return queue.splice(0)
        case 'list_sessions':
          return sessions
        case 'read_session':
          return []
        case 'start_landing_cli':
        case 'start_cli': {
          const applied = {
            model: args.model || defaults.model,
            effort: args.effort || defaults.effort,
          }
          live.set(generation, { cwd, applied })
          if (cwd) fixture.starts++
          reply(generation, 'ccg-init', { models })
          return 'D:\\Mock\\claude.exe'
        }
        case 'stop_cli':
          live.delete(generation)
          return
        case 'send_cli': {
          const { request, request_id } = args.message
          const cli = live.get(generation)
          const { applied } = cli
          if (request.subtype === 'set_model' || request.subtype === 'apply_flag_settings') {
            if (request.subtype === 'set_model') applied.model = request.model
            else applied.effort = request.settings.effortLevel
            defaults = { ...applied }
            fixture.writes.push({ cwd: cli.cwd, ...applied })
          }
          reply(generation, request_id, { ...applied, applied: { ...applied }, models })
        }
      }
    },
  }
}

async function run(browser, base, folders, useDefaults) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 800 } })
  try {
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(6000)
    await page.route('**/*', (route) =>
      route.request().url().startsWith(base) ? route.continue() : route.abort(),
    )
    if (folders) await page.clock.install()
    await page.addInitScript(mockDesktop, { a, b, folders, useDefaults })
    await page.goto(base)
    const picker = page.locator('.composer .model[aria-busy="false"]')
    async function open(project) {
      if (folders) {
        await page.evaluate((cwd) => window.fixture.launch(cwd), project.cwd)
        await page
          .locator('.shelf .project')
          .filter({ hasText: project.cwd.split('\\').pop() })
          .waitFor()
      } else {
        const id = project === a ? 'chat0' : 'chat1'
        await page.locator('.history [data-session-id="' + id + '"]').click()
        await page.locator('.history [data-session-id="' + id + '"][aria-current="page"]').waitFor()
      }
      await picker.waitFor()
    }
    const name = (project) => project.model.split('/').pop()
    const level = (project) => (project.effort === 'high' ? 'High' : 'Low')
    async function select(project) {
      await picker.click()
      await page.locator('.model-option[title="' + name(project) + '"]').click()
      await page
        .locator('.steps')
        .getByRole('button', { name: level(project), exact: true })
        .click()
      await page.keyboard.press('Escape')
      await picker
        .locator('.effort')
        .filter({ hasText: level(project) })
        .waitFor()
    }
    async function verify(project) {
      const { cwd, model, effort } = project
      const applied = await page.evaluate((cwd) => window.fixture.applied(cwd), cwd)
      assert.deepEqual(applied, { model, effort }, cwd + ' CLI settings')
      assert.equal(await picker.locator('.ellipsis').innerText(), name(project), cwd + ' model label')
      assert.equal(await picker.locator('.effort').innerText(), level(project), cwd + ' effort label')
    }
    if (folders) await picker.waitFor()
    else await open(a)
    if (!useDefaults) await select(a)
    await verify(a)
    await open(b)
    await select(b)
    await verify(b)
    const before = await page.evaluate(() => window.fixture.writes)
    await open(a)
    await verify(a)
    await open(b)
    await verify(b)
    if (folders) {
      assert.equal(await page.evaluate(() => window.fixture.starts), 2)
      // Trigger the idle process cleanup without waiting a real minute.
      await page.clock.fastForward(61000)
      assert.equal(await page.evaluate((cwd) => window.fixture.applied(cwd), a.cwd), undefined)
      await open(a)
      await verify(a)
    }
    assert.deepEqual(
      await page.evaluate(() => window.fixture.writes),
      before,
      'Switching changed CLI settings',
    )
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

const server = await createServer({
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  for (const folders of [false, true]) {
    for (const useDefaults of [false, true]) {
      const label = (folders ? 'folders + idle' : 'history') + (useDefaults ? ' inherited' : ' explicit')
      try {
        await run(browser, server.resolvedUrls.local[0], folders, useDefaults)
        console.log(label, 'passed')
      } catch (error) {
        process.exitCode = 1
        console.error(label, error)
      }
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
