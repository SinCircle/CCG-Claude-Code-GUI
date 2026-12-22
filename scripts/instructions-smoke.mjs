// Windows · node scripts/instructions-smoke.mjs
// Real settings and chat UI, no OS clipboard, native files or Claude process.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const project = 'C:\\Work\\Current project'
const config = 'D:\\Custom profile\\个人配置'

function desktop({ project, config }) {
  const events = {}
  const callbacks = []
  const test = (window.fixture = { copies: [], starts: [], turns: [], files: [], prepared: [] })
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      async writeText(text) {
        if (test.rejectCopy) throw new DOMException('Denied', 'NotAllowedError')
        test.copies.push(text)
      },
    },
  })
  function reply(generation, request_id) {
    const message = {
      type: 'control_response',
      response: { request_id, subtype: 'success', response: {} },
    }
    queueMicrotask(() => events['cli-event']({ payload: { generation, message } }))
  }
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: (fn) => callbacks.push(fn) - 1,
    async invoke(command, args = {}) {
      switch (command) {
        case 'plugin:event|listen':
          events[args.event] = callbacks[args.handler]
          return args.handler
        case 'window_in_foreground':
          return true
        case 'launch_args':
          return { mode: 'new', cwd: project }
        case 'take_launches':
        case 'list_sessions':
          return []
        case 'cli_info':
          return { path: 'C:\\Mock\\claude.exe', version: '1.2.3' }
        case 'list_claude_files':
          return [
            {
              scope: 'project',
              key: 'project/CLAUDE.md',
              name: 'CLAUDE.md',
              path: project + '\\CLAUDE.md',
              exists: true,
            },
            {
              scope: 'user',
              key: 'user/CLAUDE.md',
              name: 'CLAUDE.md',
              path: config + '\\CLAUDE.md',
              exists: false,
            },
          ]
        case 'read_claude_file':
        case 'save_claude_file':
          test.files.push(command)
          throw Error('The prompt must be independent of personal file contents')
        case 'prepare_instruction_directory':
          test.prepared.push(args.path)
          if (test.rejectFolder) throw 'invalid_path'
          return config
        case 'cli_trust':
          return args.cwd === project
        case 'start_cli':
          test.starts.push(args)
          reply(args.generation, 'ccg-init')
          return 'C:\\Mock\\claude.exe'
        case 'send_cli':
          if (args.message.type === 'user') test.turns.push(args)
          else reply(args.generation, args.message.request_id)
      }
    },
  }
}

const server = await createServer({
  cacheDir: '.qa/instructions-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1060, height: 760 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(desktop, { project, config })
  await page.goto(base)
  const draft = 'Keep this draft in the original project'
  const editor = page.locator('.composer textarea')
  await editor.fill(draft)
  await page.keyboard.press('Control+,')
  const settings = page.locator('.settings')
  await settings.locator('[data-page="instructions"]').click()
  const dialog = settings.locator('dialog[open]')
  const action = (name) => dialog.getByRole('button', { name, exact: true })
  const open = async () => {
    await settings.getByRole('button', { name: 'CCG instructions', exact: true }).click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /all projects/i)
    assert.match(await dialog.innerText(), /CLAUDE\.md/)
    assert.equal(await dialog.locator('summary').count(), 0)
    assert.ok(
      await dialog
        .locator('pre')
        .evaluate(
          (el) =>
            el.clientHeight > 0 && el.clientHeight < el.scrollHeight && el.clientWidth >= el.scrollWidth,
        ),
    )
  }
  const closed = () => settings.locator('dialog').waitFor({ state: 'detached' })
  const fixture = () => page.evaluate(() => window.fixture)
  const rules = (text) => {
    const block = text.match(/<!-- CCG:START -->([\s\S]+?)<!-- CCG:END -->/)
    assert.ok(block, 'Missing CCG rules block')
    return block[1]
  }
  const screenshot = async (name) => {
    if (!process.env.CCG_SCREENSHOTS) return
    await dialog.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)))
    await page.screenshot({ path: process.env.CCG_SCREENSHOTS + '/' + name + '.png' })
  }

  // The shared dialog must still protect manual edits in the file editor.
  await settings.getByRole('button', { name: /Create Personal instructions/ }).click()
  const manual = settings.getByRole('textbox', { name: 'CLAUDE.md' })
  await manual.fill('Unsaved rules')
  const back = settings.getByRole('button', { name: 'Back to list' })
  await back.click()
  await action('Keep editing').click()
  await closed()
  assert.equal(await manual.inputValue(), 'Unsaved rules')
  await back.click()
  await action('Discard changes').click()
  await closed()
  await manual.waitFor({ state: 'detached' })

  await open()
  await action('Cancel').click()
  await closed()
  await open()
  await page.keyboard.press('Escape')
  await closed()
  await settings.waitFor()
  assert.deepEqual((await fixture()).copies, [])
  await open()
  await screenshot('instructions-en')
  const preview = await dialog.locator('pre').textContent()
  await action('Copy only').click()
  await closed()
  const { copies } = await fixture()
  assert.equal(copies.length, 1)
  const [prompt] = copies
  assert.equal(prompt, preview)
  assert.ok(prompt.includes(config + '\\CLAUDE.md'))
  assert.match(rules(prompt), /every user message.*before continuing.*lack context/)
  assert.ok(!prompt.includes(project))
  assert.equal(await editor.inputValue(), draft)

  await page.evaluate(() => (window.fixture.rejectCopy = true))
  await open()
  await action('Handle it for me').click()
  await dialog.getByRole('alert').waitFor()
  await dialog.locator('pre').waitFor()
  assert.deepEqual((await fixture()).prepared, [])
  assert.deepEqual((await fixture()).copies, [prompt])
  await action('Cancel').click()
  await closed()
  await page.evaluate(() => Object.assign(window.fixture, { rejectCopy: false, rejectFolder: true }))
  await open()
  await action('Handle it for me').click()
  await dialog.getByRole('alert').waitFor()
  assert.deepEqual((await fixture()).prepared, [config + '\\CLAUDE.md'])
  assert.equal(await editor.inputValue(), draft)

  await page.evaluate(() => (window.fixture.rejectFolder = false))
  await action('Handle it for me').click()
  const trust = page.getByRole('button', { name: 'Trust folder and continue' })
  await trust.waitFor()
  const pending = await fixture()
  assert.equal(pending.copies.at(-1), prompt)
  assert.deepEqual(
    pending.starts.map((s) => s.cwd),
    [project],
  )
  assert.deepEqual(pending.turns, [])
  assert.equal(await editor.inputValue(), prompt)
  await trust.click()
  await page.waitForFunction(() => window.fixture.turns.length > 0)
  const { starts, turns, files } = await fixture()
  assert.deepEqual(
    starts.map((s) => s.cwd),
    [project, config],
  )
  assert.equal(starts[1].resume, null)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].generation, starts[1].generation)
  assert.deepEqual(turns[0].message.message.content, [{ type: 'text', text: prompt }])
  assert.deepEqual(files, [])
  const previous = await page.evaluate(async (project) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const old = ui.tabs.find((tab) => tab.cwd === project)
    return { draft: old.draft.text, panel: old.panel }
  }, project)
  assert.deepEqual(previous, { draft, panel: '' })

  // The same config directory is now trusted. Running setup again must start
  // a fresh session, not steer the one currently handling the first request.
  await page.setViewportSize({ width: 440, height: 650 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(async () => (await import('/src/lib/session.svelte.ts')).ui.app.setLang('zh'))
  await page.keyboard.press('Control+,')
  await settings.locator('[data-page="instructions"]').click()
  await settings.getByRole('button', { name: 'CCG 适配提示词', exact: true }).click()
  await dialog.waitFor()
  await screenshot('instructions-zh-narrow')
  const zh = await dialog.locator('pre').textContent()
  assert.ok(zh.includes(config + '\\CLAUDE.md'))
  assert.match(rules(zh), /每次收到用户消息.*再继续.*缺少背景/)
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await action('帮我处理').click()
  await page.waitForFunction(() => window.fixture.turns.length === 2)
  const repeat = await fixture()
  assert.equal(repeat.starts.length, 3)
  assert.equal(repeat.starts[2].cwd, config)
  assert.equal(repeat.starts[2].resume, null)
  assert.equal(repeat.turns[1].generation, repeat.starts[2].generation)
  assert.equal(repeat.copies.at(-1), zh)
  assert.deepEqual(repeat.turns[1].message.message.content, [{ type: 'text', text: zh }])
  assert.deepEqual(repeat.files, [])
  assert.deepEqual(errors, [])
  console.log('CCG instructions, copy failures, custom location, trust and draft retention passed')
} finally {
  await browser?.close()
  await server.close()
}
