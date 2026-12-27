// Windows · node scripts/instructions-smoke.mjs
// Real settings and chat UI, no OS clipboard, native files or Claude process.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const project = 'C:\\Work\\Current project'
const config = 'D:\\Custom profile\\个人配置'
const workspace = 'C:\\Users\\Mock\\.ccg\\default-workspace'

function desktop({ project, config, workspace }) {
  localStorage.setItem('cf:onboarding', 'done')
  const events = {}
  const callbacks = []
  const test = (window.fixture = { copies: [], starts: [], turns: [], files: [], prepared: [] })
  const prompts = new Map()
  test.receive = (message) =>
    events['cli-event']({ payload: { generation: test.starts.at(-1).generation, message } })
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
      if (args.kind === 'prompts') {
        if (args.cwd !== '') throw Error('Presets must not depend on a project')
        if (command === 'list_claude_files')
          return Array.from(prompts.keys(), (key) => ({
            key,
            name: key.slice(5),
            path: config + '\\ccg\\prompts\\' + key.slice(5),
            scope: 'user',
            exists: true,
          }))
        if (command === 'read_claude_file') return prompts.get(args.key)
        if (command === 'save_claude_file') {
          if (args.original !== (prompts.get(args.key) ?? null)) throw 'conflict'
          prompts.set(args.key, args.content)
          return
        }
      }
      switch (command) {
        case 'plugin:dialog|open':
          return test.imports
        case 'import_prompt_file': {
          const key = 'user/' + args.path.split('\\').pop()
          if (prompts.has(key)) throw 'conflict'
          prompts.set(key, 'Imported')
          return
        }
        case 'delete_prompt_file':
          prompts.delete(args.key)
          return
        case 'plugin:event|listen':
          events[args.event] = callbacks[args.handler]
          return args.handler
        case 'window_in_foreground':
          return true
        case 'launch_args':
          return { mode: 'new', cwd: project }
        case 'default_workspace':
          return workspace
        case 'is_project_folder':
          return args.path === project || args.path === workspace
        case 'read_session':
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
  await page.addInitScript(desktop, { project, config, workspace })
  await page.goto(base)
  const draft = 'Keep this draft in the original project'
  const editor = page.locator('.composer textarea')
  await editor.fill(draft)
  const settings = page.locator('.settings')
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
    assert.equal(text.split('<!-- CCG:START -->').length, 2)
    assert.equal(text.split('<!-- CCG:END -->').length, 2)
    const block = text.match(/<!-- CCG:START -->([\s\S]+?)<!-- CCG:END -->/)
    assert.ok(block, 'Missing CCG rules block')
    const rules = block[1].trim()
    assert.ok(rules.includes('`CCG preview`') && rules.includes('`mermaid`'))
    const chart = JSON.parse(rules.match(/`(\{"type":"bar".*?\})`/)?.[1])
    assert.equal(chart.labels.length, chart.values.length)
    return rules
  }
  // The examples in the prompt should remain usable in ordinary prose.
  const checkCitation = async (rules, lang) => {
    const sample = rules.match(/`(\[[^\]]+\]\(<[^>]+:23>\))`/)
    assert.ok(sample, 'Missing source line example')
    const ref = await page.evaluate(
      async ([sample, lang]) => {
        const { createParser } = await import('/src/lib/fold/markdown.ts')
        const parser = createParser(lang === 'zh')
        const prose = lang === 'zh' ? '改动集中在' + sample + '。' : 'See the ' + sample + '.'
        const doc = new DOMParser().parseFromString(parser.parse(prose), 'text/html')
        const link = doc.querySelector('p > button.file-link')
        return link && [link.textContent, link.dataset.filePath, link.dataset.fileLine]
      },
      [sample[1], lang],
    )
    assert.deepEqual(
      ref,
      lang === 'zh'
        ? ['重试逻辑', 'D:/项目/retry.ts', '23']
        : ['Retry logic', 'D:/Project/retry.ts', '23'],
    )
  }
  const screenshot = async (name, surface = dialog) => {
    if (!process.env.CCG_SCREENSHOTS) return
    await surface.evaluate((el) =>
      Promise.allSettled(
        el
          .getAnimations({ subtree: true })
          .filter((a) => a.effect.getTiming().iterations !== Infinity)
          .map((a) => a.finished),
      ),
    )
    await page.screenshot({ path: process.env.CCG_SCREENSHOTS + '/' + name + '.png' })
  }

  // Apply presets to this chat via its title. Ordinary new chat never inherits them.
  const pen = page.locator('.new-chat')
  const trigger = page.locator('.prompt-trigger')
  const picker = page.locator('.picker[role="dialog"]')
  async function checkTrigger(count) {
    const read = () =>
      trigger.evaluate(async (el) => {
        await Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished))
        const style = getComputedStyle(el)
        return {
          label: el.innerText.trim(),
          color: style.color,
          background: style.backgroundColor,
          arrow: getComputedStyle(el.querySelector('svg')).opacity,
          width: el.getBoundingClientRect().width,
        }
      })
    await editor.click()
    const idle = await read()
    assert.equal(idle.label, count ? 'ex' + count : '')
    assert.equal(idle.background, 'rgba(0, 0, 0, 0)')
    assert.equal(idle.arrow, '0')
    await page.locator('header .caption').hover()
    assert.equal((await read()).arrow, '1')
    // The draggable gap between the caption and button must not interrupt hover.
    const box = await trigger.boundingBox()
    await page.mouse.move(box.x - 1, box.y + box.height / 2)
    assert.equal((await read()).arrow, '1')
    await trigger.hover()
    const hover = await read()
    assert.notEqual(hover.color, idle.color)
    assert.notEqual(hover.background, idle.background)
    assert.equal(hover.arrow, '1')
    assert.equal(hover.width, idle.width)
    await editor.hover()
    assert.deepEqual(await read(), idle)
  }
  async function checkRoll(from, to) {
    const frame = await trigger.evaluate(async (el) => {
      const incoming = el.querySelector('.roll-in')
      const outgoing = el.querySelector('.roll-out')
      const animations = el.getAnimations({ subtree: true })
      const frame = {
        from: outgoing?.dataset.label,
        to: incoming.textContent,
        rolling: !!incoming.getAnimations().length,
      }
      await Promise.allSettled(animations.map((a) => a.finished))
      return frame
    })
    assert.deepEqual(frame, { from, to, rolling: true })
  }
  await pen.click({ button: 'right' })
  await page.locator('[data-action="new"]').waitFor()
  assert.equal(await page.locator('[data-action="new-with-prompt"]').count(), 0)
  await page.keyboard.press('Escape')
  async function choosePrompt() {
    await trigger.click()
    await picker.waitFor()
  }
  const button = (name) => settings.getByRole('button', { name, exact: true })
  const name = '代码 审查.txt'
  const edit = button('Edit ' + name)
  const remove = button('Delete ' + name)
  const pencil = edit.locator('.file-action')
  const saved = page.locator('.toast[role="status"]').filter({ hasText: /^\s*Saved\s*$/ })
  async function checkFileActions() {
    const row = edit.locator('..')
    const read = () =>
      row.evaluate(async (el) => {
        await Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished))
        const clear = (node) => getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)'
        const actions = [...el.querySelectorAll('.file-action')]
        return {
          clear: clear(el.querySelector('.file-open')),
          active: actions.map((node) => !clear(node)),
          opacity: actions.map((node) => Number(getComputedStyle(node).opacity)),
          sizes: actions.map((node) => [node.offsetWidth, node.offsetHeight]),
          width: el.querySelector('.row-copy').offsetWidth,
        }
      })
    await settings.locator('h1').hover()
    const idle = await read()
    assert.deepEqual(idle.opacity, [0, 0])
    assert.deepEqual(idle.sizes[0], idle.sizes[1])
    for (const [index, item] of [pencil, remove].entries()) {
      await item.hover()
      const hover = await read()
      assert.ok(hover.clear)
      assert.deepEqual(hover.active, [index === 0, index === 1])
      assert.deepEqual(hover.opacity, [1, 1])
      assert.equal(hover.width, idle.width)
    }
  }
  const back = button('Back to list')
  await checkTrigger(0)
  await choosePrompt()
  // File rows appear at full height, even when the list arrives after mount.
  await page.evaluate(() => {
    const animate = Element.prototype.animate
    window.fixture.rowTransitions = 0
    Element.prototype.animate = function (...args) {
      if (this.matches('[data-section="prompts"] .collection-row.file')) {
        window.fixture.rowTransitions++
      }
      return animate.apply(this, args)
    }
  })
  await picker.getByText('Manage prompts').click()
  await button('New prompt').click()
  await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('代码 审查')
  await settings.locator('textarea').fill('Review with tests')
  await button('Save').click()
  await saved.waitFor()
  await edit.waitFor()
  assert.ok(
    await saved.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom <=
        document.querySelector('header').getBoundingClientRect().bottom,
    ),
  )
  await checkFileActions()
  await saved.waitFor({ state: 'detached', timeout: 4000 })
  await settings.locator('[data-page="keys"]').click()
  await edit.waitFor({ state: 'detached' })
  await settings.locator('[data-page="prompts"]').click()
  await edit.waitFor()
  assert.equal((await fixture()).rowTransitions, 0)
  await edit.click()
  assert.equal(await settings.locator('textarea').inputValue(), 'Review with tests')
  await settings.locator('textarea').fill('Prioritize correctness')
  await button('Save').click()
  await page.evaluate((name) => {
    window.fixture.imports = [name, 'Notes.md', 'Style.txt', 'A.txt', 'B.txt', 'C.txt', 'D.txt'].map(
      (file) => 'C:\\Imports\\' + file,
    )
  }, name)
  await button('Import').click()
  await settings.getByText(/already exists/).waitFor()
  assert.equal((await fixture()).rowTransitions, 0)
  await edit.click()
  assert.equal(await settings.locator('textarea').inputValue(), 'Prioritize correctness')
  await back.click()
  await button('Delete D.txt').click()
  await action('Cancel').click()
  await closed()
  await button('Delete D.txt').click()
  await action('Delete').click()
  await closed()
  await button('Delete D.txt').waitFor({ state: 'detached' })
  await screenshot('prompt-settings', settings)
  await page.setViewportSize({ width: 440, height: 650 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html.dark').waitFor()
  await checkFileActions()
  await screenshot('prompt-settings-narrow', settings)
  for (const selector of ['.page-heading', '.page-actions', '.section-bar'])
    assert.ok(await settings.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  assert.equal(await editor.inputValue(), draft)
  await choosePrompt()
  const search = picker.getByRole('textbox', { name: 'Search prompts' })
  await search.waitFor()
  await screenshot('prompt-picker', picker)
  await search.fill('notes')
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await search.fill('审查')
  assert.deepEqual(await picker.locator('.prompts button span').allTextContents(), [name])
  await search.press('Enter')
  await checkRoll('', 'ex1')
  await search.press('Escape')
  await picker.getByText('Notes.md').click()
  await checkRoll('ex1', 'ex2')
  await screenshot('prompt-selected', picker)
  assert.equal((await fixture()).starts.length, 1)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
  await page.waitForFunction(() => window.fixture.starts.length === 2)
  const selected = ['user/' + name, 'user/Notes.md']
  assert.deepEqual((await fixture()).starts.at(-1).promptKeys, selected)
  assert.equal((await fixture()).starts.at(-1).cwd, project)
  assert.equal(await trigger.getAttribute('title'), 'System prompts · ' + name + ' · Notes.md')
  await checkTrigger(2)
  assert.equal(await editor.inputValue(), draft)
  assert.deepEqual((await fixture()).turns, [])
  await screenshot('prompt-chat', trigger)
  await editor.press('Enter')
  await page.waitForFunction(() => window.fixture.turns.length === 1)
  const sent = (await fixture()).turns[0].message
  assert.deepEqual(sent.message.content, [{ type: 'text', text: draft }])
  await page.evaluate(() =>
    window.fixture.receive({ type: 'system', subtype: 'init', session_id: 'same-chat' }),
  )
  await choosePrompt()
  await picker.getByText(name).click()
  await picker.getByText('Applies when idle').waitFor()
  await editor.click()
  await picker.waitFor({ state: 'detached' })
  assert.equal((await fixture()).starts.length, 2)
  await page.evaluate((uuid) => {
    const { receive } = window.fixture
    const snapshot = { type: 'system', subtype: 'background_tasks_changed' }
    receive({ ...snapshot, tasks: [{ task_id: 'bg', task_type: 'local_bash', is_backgrounded: true }] })
    receive({
      type: 'result',
      subtype: 'success',
      session_id: 'same-chat',
      result: 'Started',
      user_message_uuids: [uuid],
    })
    receive({ ...snapshot, tasks: [] })
  }, sent.uuid)
  // No disconnect between the background receipt and Claude's follow-up.
  assert.equal((await fixture()).starts.length, 2)
  await page.evaluate(() => {
    const { receive } = window.fixture
    receive({ type: 'system', subtype: 'status', status: 'requesting' })
    receive({ type: 'result', subtype: 'success', session_id: 'same-chat', result: 'Done' })
  })
  await page.waitForFunction(() => window.fixture.starts.length === 3)
  const resumed = (await fixture()).starts.at(-1)
  assert.equal(resumed.resume, 'same-chat')
  assert.deepEqual(resumed.promptKeys, ['user/Notes.md'])
  assert.equal((await fixture()).turns.length, 1)
  await pen.click()
  await page.waitForFunction(() => window.fixture.starts.length === 4)
  assert.equal((await fixture()).starts.at(-1).cwd, workspace)
  assert.deepEqual((await fixture()).starts.at(-1).promptKeys, [])
  assert.deepEqual((await fixture()).files, [])
  // The original folder stays open when a new chat uses the default workspace.
  const restored = await page.evaluate(async (cwd) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    await ui.app.enter(cwd, { id: 'same-chat', cwd, title: 'Test', updated: Date.now() })
    return { cwd: ui.app.cwd, id: ui.app.id, promptKeys: [...ui.app.promptKeys] }
  }, project)
  assert.deepEqual(restored, { cwd: project, id: 'same-chat', promptKeys: ['user/Notes.md'] })
  assert.equal((await fixture()).starts.length, 4)
  assert.equal(await trigger.locator('.roll-out').count(), 0)
  await page.setViewportSize({ width: 1060, height: 760 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('html.dark').waitFor({ state: 'detached' })
  await checkTrigger(1)
  await choosePrompt()
  await screenshot('prompt-light', picker)
  await picker.getByText('Clear all').click()
  await checkRoll('ex1', '')
  await editor.click()
  await page.waitForFunction(() => window.fixture.starts.length === 5)
  assert.deepEqual((await fixture()).starts.at(-1).promptKeys, [])
  assert.equal((await fixture()).starts.at(-1).resume, 'same-chat')
  assert.equal((await fixture()).turns.length, 1)
  console.log('System prompt presets, order, draft, idle reconnect, resume, clear and isolation passed')
  await page.reload()
  await editor.fill(draft)
  await page.keyboard.press('Control+,')
  await settings.locator('[data-page="instructions"]').click()

  // The shared dialog must still protect manual edits in the file editor.
  await settings.getByRole('button', { name: /Create Personal instructions/ }).click()
  const manual = settings.getByRole('textbox', { name: 'CLAUDE.md' })
  await manual.fill('Unsaved rules')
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
  assert.match(prompt, /replace only the old standard rules.*Keep custom additions/)
  const enRules = rules(prompt)
  assert.match(
    enRules,
    /each subagent, background task or workflow.*Before every update or final answer.*list.*latest status/,
  )
  assert.match(enRules, /unfinished or its result unread.*progress only.*keep working or wait/)
  assert.match(enRules, /every user message.*before continuing.*lack context/)
  assert.match(enRules, /a sentence or two.*what changed/)
  assert.match(enRules, /Lead the final answer.*stand on its own.*observations from inferences/)
  assert.match(enRules, /lists for parallel points.*tables for comparisons/)
  assert.match(enRules, /in the sentence it supports.*material you checked.*attribute/)
  assert.ok(enRules.includes('[Label](<absolute path>)'))
  await checkCitation(enRules, 'en')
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
  await page.waitForFunction(() => window.fixture.turns.length > 0)
  const { starts, turns, files, copies: sentCopies } = await fixture()
  assert.equal(sentCopies.at(-1), prompt)
  assert.equal(await page.locator('dialog[open]').count(), 0)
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

  // Running setup again must start a fresh session.
  await settings.waitFor({ state: 'detached' })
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
  assert.match(zh, /只在块内.*替换旧版通用规则.*保留自定义内容/)
  const zhRules = rules(zh)
  assert.match(zhRules, /子代理、后台任务或工作流.*每次汇报前.*派出记录逐项核对/)
  assert.match(zhRules, /有一项未完成或结果未读.*只报进度.*继续工作或等待/)
  assert.match(zhRules, /每次收到用户消息.*再继续.*缺少背景/)
  assert.match(zhRules, /一两句.*新进展/)
  assert.match(zhRules, /最终答复先给结论.*单看这条.*实测和推断/)
  assert.match(zhRules, /并列要点用列表.*横向对比用小表/)
  assert.match(zhRules, /句中的链接.*只引核对过的材料.*注明出处/)
  assert.ok(zhRules.includes('[名称](<绝对路径>)'))
  await checkCitation(zhRules, 'zh')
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
  console.log(
    'CCG instructions, copy failures, custom location, direct opening and draft retention passed',
  )
} finally {
  await browser?.close()
  await server.close()
}
