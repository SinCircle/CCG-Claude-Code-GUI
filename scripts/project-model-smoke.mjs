// Windows: node scripts/project-model-smoke.mjs
// Each mock CLI has independent applied settings. New processes inherit the
// last selection unless CCG restores the project explicitly at launch.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const a = { cwd: 'D:\\Projects\\Alpha', model: 'provider/alpha', effort: 'high' }
const b = { cwd: 'D:\\Projects\\Beta', model: 'provider/beta', effort: 'low' }

function mockDesktop({ a, b, folders, useDefaults }) {
  localStorage.setItem('cf:onboarding', 'done')
  const workspace = 'C:\\Users\\Mock\\.ccg\\default-workspace'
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
    trustChecks: 0,
    launches: [],
    probes: [],
    clipboard: [],
    foreground: true,
    notices: [],
    drop(type, position, paths) {
      events['tauri://drag-' + type]({ payload: { position, paths } })
    },
    writes: [],
    resetOnModel: '',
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
          return fixture.foreground
        case 'clipboard_files':
          return fixture.clipboard
        case 'notify_session':
          fixture.notices.push(args)
          return
        case 'plugin:dialog|open':
          return b.cwd
        case 'is_project_folder':
          fixture.probes.push(args.path)
          return args.path === a.cwd || args.path === b.cwd || args.path === workspace
        case 'cli_trust':
          fixture.trustChecks++
          return false
        case 'launch_args':
          return { mode: folders ? 'new' : 'global', cwd: a.cwd }
        case 'default_workspace':
          return workspace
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
          if (cwd) {
            fixture.starts++
            fixture.launches.push({
              cwd,
              model: args.model,
              permission: args.permission,
              effort: args.effort,
            })
          }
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
            if (request.subtype === 'set_model') {
              applied.model = request.model
              // Some CLIs silently restore a per-model setting on model changes.
              if (fixture.resetOnModel) applied.effort = fixture.resetOnModel
              fixture.resetOnModel = ''
            } else applied.effort = request.settings.effortLevel
            defaults = { ...applied }
            fixture.writes.push({ cwd: cli.cwd, subtype: request.subtype, ...applied })
          }
          reply(generation, request_id, {
            ...applied,
            applied: { ...applied },
            levels: { [a.model]: 'medium', [b.model]: 'high', baseline: 'low' },
            models,
          })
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
    const level = ({ effort }) => ({ low: 'Low', high: 'High', max: 'Max' })[effort]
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
    async function checkMax() {
      const max = { ...a, effort: 'max' }
      const changes = () => page.evaluate(() => window.fixture.writes.splice(0))
      await changes()
      await picker.click()
      const menu = page.locator('.floating.choice:not([inert])')
      const ready = menu.and(page.locator('[aria-busy="false"]'))
      // Start both selections in one task, before the first CLI response.
      await menu.evaluate((el) => {
        Array.from(el.querySelectorAll('.steps button'))
          .find((button) => button.innerText.trim() === 'Max')
          .click()
        el.querySelector('.model-option[title="baseline"]').click()
      })
      await ready.waitFor()
      await verify({ ...max, model: 'baseline' })
      const rapid = await changes()
      assert.equal(rapid.filter((x) => x.subtype === 'apply_flag_settings').length, 1)
      assert.ok(rapid.every((x) => x.subtype !== 'apply_flag_settings' || x.effort === 'max'))

      await menu.locator('.model-option[title="beta"]').click()
      await ready.waitFor()
      const beta = { ...max, model: b.model }
      await verify(beta)
      assert.deepEqual(await changes(), [{ ...beta, subtype: 'set_model' }])

      await page.evaluate(() => (window.fixture.resetOnModel = 'high'))
      await menu.locator('.model-option[title="alpha"]').click()
      await ready.waitFor()
      await verify(max)
      assert.deepEqual(await changes(), [
        { ...a, subtype: 'set_model' },
        { ...max, subtype: 'apply_flag_settings' },
      ])
      await page.keyboard.press('Escape')

      // A lower setting can also surface on focus, independent of set_model.
      await page.evaluate((cwd) => {
        window.fixture.applied(cwd).effort = 'medium'
        window.dispatchEvent(new Event('focus'))
      }, a.cwd)
      await verify(max)
      assert.deepEqual(await changes(), [{ ...max, subtype: 'apply_flag_settings' }])
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await verify(max)
      assert.deepEqual(await changes(), [], 'Refreshing matching settings rewrote effort')
      return max
    }
    if (folders) await picker.waitFor()
    else await open(a)
    if (!useDefaults) await select(a)
    await verify(a)
    const alpha = useDefaults ? a : await checkMax()
    await open(b)
    await select(b)
    await verify(b)
    const before = await page.evaluate(() => window.fixture.writes)
    await open(a)
    await verify(alpha)
    await open(b)
    await verify(b)
    if (folders) {
      assert.equal(await page.evaluate(() => window.fixture.starts), 2)
      // Trigger the idle process cleanup without waiting a real minute.
      await page.clock.fastForward(61000)
      assert.equal(await page.evaluate((cwd) => window.fixture.applied(cwd), a.cwd), undefined)
      await open(a)
      await verify(alpha)
    }
    assert.deepEqual(
      await page.evaluate(() => window.fixture.writes),
      before,
      'Switching changed CLI settings',
    )
    if (!folders && !useDefaults) {
      // The first global new chat changes projects. Verify inheritance
      // between two fresh chats in the same default workspace.
      const previous = await page.evaluate(() => window.fixture.starts)
      await page.keyboard.press('Control+n')
      await page.waitForFunction((n) => window.fixture.starts > n, previous)
      await picker.waitFor()
      const workspace = 'C:\\Users\\Mock\\.ccg\\default-workspace'
      assert.equal(await page.evaluate(() => window.fixture.launches.at(-1).cwd), workspace)
      const starts = await page.evaluate(async () => {
        const { ui } = await import('/src/lib/session.svelte.ts')
        await ui.app.configure('permission', 'plan')
        await ui.app.configure('effort', 'max')
        return window.fixture.starts
      })
      await page.keyboard.press('Control+n')
      await page.waitForFunction((n) => window.fixture.starts > n, starts)
      await picker.waitFor()
      assert.deepEqual(await page.evaluate(() => window.fixture.launches.at(-1)), {
        cwd: workspace,
        model: b.model,
        permission: 'plan',
        effort: 'max',
      })
    }
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

async function projectSwitch(browser, base) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1060, height: 760 } })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(5500)
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(mockDesktop, { a, b, folders: true })
  // The first navigation includes Vite's cold module compilation.
  await page.goto(base, { timeout: 45000 })
  const shelf = page.locator('.shelf .project')
  const trigger = page.locator('.switch-project')
  const list = page.locator('.project-list')
  const beta = list.getByRole('menuitem', { name: 'Beta' })
  await page.locator('.composer .model[aria-busy="false"]').waitFor()
  await shelf.click()
  await trigger.hover()
  await beta.waitFor()
  await page.waitForTimeout(220)
  const anchor = await trigger.boundingBox()
  const row = await beta.boundingBox()
  assert.ok((await list.boundingBox()).x >= anchor.x + anchor.width)
  assert.deepEqual(await list.getByRole('menuitem').allInnerTexts(), ['Beta', 'New project'])
  await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2, { steps: 10 })
  await page.waitForTimeout(250)
  await beta.click()
  await shelf.filter({ hasText: 'Beta' }).waitFor()
  await page.evaluate(async (cwd) => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    ui.app.defaultProject = cwd
  }, a.cwd)
  await page.keyboard.press('Control+n')
  await shelf.filter({ hasText: 'Alpha' }).waitFor()
  await page.mouse.move(1, 1)
  await page.setViewportSize({ width: 390, height: 540 })
  await shelf.press('Enter')
  await trigger.waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await beta.waitFor()
  assert.equal(await beta.evaluate((el) => el.matches(':focus')), true)
  await page.waitForTimeout(220)
  const box = await list.boundingBox()
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 540)
  await page.keyboard.press('Escape')
  await list.waitFor({ state: 'hidden' })
  assert.equal(await trigger.evaluate((el) => el.matches(':focus')), true)
  await page.keyboard.press('ArrowRight')
  await list.getByRole('menuitem', { name: 'New project' }).click()
  await shelf.filter({ hasText: 'Beta' }).waitFor()
  assert.deepEqual(errors, [])
  await page.close()
}

async function projectDrop(browser, base) {
  const page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1.5,
  })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(12000)
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(mockDesktop, { a, b })
  await page.goto(base)
  const send = async (selector, type, paths) =>
    page
      .locator(selector)
      .first()
      .evaluate(
        (el, { type, paths }) => {
          const r = el.getBoundingClientRect()
          const x = (r.left + r.width / 2) * devicePixelRatio
          const y = (r.top + r.height / 2) * devicePixelRatio
          window.fixture.drop(type, { x, y }, paths)
        },
        { type, paths },
      )
  const sidebar = 'nav.history'
  const editor = '.composer textarea'
  const newChat = '.left-actions'
  const startup = page.locator('.landing')
  await startup.waitFor()
  await page.locator(sidebar + ' .settings-link').waitFor()
  await send(sidebar, 'enter', [a.cwd])
  await page.locator(sidebar + '[data-file-drop]').waitFor()
  await send(sidebar, 'leave')
  assert.equal(await page.locator('[data-file-drop]').count(), 0)
  assert.ok(await startup.isVisible())
  await send(sidebar, 'drop', [a.cwd])
  await page.locator(editor).waitFor()
  await page.locator(editor).fill('Draft')
  await send(newChat, 'enter', [b.cwd])
  await page.locator(newChat + '[data-file-drop]').waitFor()
  await send(editor, 'over')
  await page.locator('.composer[data-file-drop]').waitFor()
  await send(editor, 'drop', [b.cwd])
  await page.waitForFunction(() => document.querySelector('.composer textarea').value.includes('Beta'))
  await page.locator('header .side-button').click()
  await page.locator('aside .side-chat').hover()
  const side = '.side-chat textarea'
  const file = a.cwd + '\\资料\\计划 ①.docx'
  const image = b.cwd + '\\图片.png'
  const paste = async (selector, paths) => {
    await page.evaluate((paths) => {
      window.fixture.clipboard = paths
    }, paths)
    await page.locator(selector).click({ button: 'right' })
    await page.locator('.context-menu:not([inert]) [data-action=paste]').click()
  }
  const readDrafts = () =>
    page.evaluate(async () => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      return [ui.app.draft.text, ui.app.sideDraft, ui.app.draft.files.length]
    })
  const initial = await readDrafts()
  await paste(side, [file, b.cwd, file, image])
  await page.locator('.side-chat mark.file-link').nth(2).waitFor()
  assert.deepEqual(await readDrafts(), [
    initial[0],
    '@"' + file + '" @"' + b.cwd + '" @"' + image + '" ',
    0,
  ])
  await send(side, 'enter', [a.cwd])
  await page.locator('.side-chat .entry[data-file-drop]').waitFor()
  await send(side, 'drop', [a.cwd])
  await page.locator('.side-chat mark.file-link').nth(3).waitFor()
  const afterSide = await readDrafts()
  assert.equal(afterSide[0], initial[0])
  assert.ok(afterSide[1].endsWith('@"' + a.cwd + '" '))
  await paste(editor, [image, file])
  await page.locator('.composer mark.file-link').nth(2).waitFor()
  const afterMain = await readDrafts()
  assert.ok(afterMain[0].includes('@"' + image + '" @"' + file + '"'))
  assert.equal(afterMain[1], afterSide[1])
  assert.equal(afterMain[2], 0)
  // A late response must not paste into a different draft or replace edits.
  assert.equal(
    await page.evaluate(async () => {
      const { pasteFiles } = await import('/src/lib/fileInput.ts')
      const field = document.querySelector('.side-chat textarea')
      field.focus()
      const pending = pasteFiles(field)
      document.querySelector('.composer textarea').focus()
      return await pending
    }),
    true,
  )
  assert.deepEqual(await readDrafts(), afterMain)
  const probes = await page.evaluate(() => window.fixture.probes.length)
  await send('aside .side-chat', 'drop', [b.cwd + '\\notes.txt'])
  await page.waitForFunction(() =>
    document.querySelector('.composer textarea').value.includes('notes.txt'),
  )
  const before = await page.locator(editor).inputValue()
  await send('aside .side-chat', 'drop', [b.cwd])
  await page.waitForFunction(
    (text) => document.querySelector('.composer textarea').value !== text,
    before,
  )
  assert.equal(await page.evaluate(() => window.fixture.probes.length), probes)
  await send(sidebar, 'drop', [a.cwd, b.cwd + '\\report.txt'])
  await page.waitForFunction(() =>
    document.querySelector('.composer textarea').value.includes('report.txt'),
  )
  assert.equal(await page.evaluate(() => window.fixture.probes.length), probes)
  await send(sidebar, 'drop', [a.cwd + '\\library.md'])
  await page.waitForFunction(() =>
    document.querySelector('.composer textarea').value.includes('library.md'),
  )
  assert.equal(await page.evaluate(() => window.fixture.starts), 1)
  const draft = await page.locator(editor).inputValue()
  await send(newChat, 'drop', [b.cwd])
  await page.waitForFunction(() => window.fixture.starts === 2)
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert.equal(await page.evaluate(() => window.fixture.trustChecks), 0)
  assert.deepEqual(
    await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('cf:trust:'))),
    [],
  )
  assert.deepEqual(await page.evaluate(() => window.fixture.launches.map((s) => s.cwd)), [a.cwd, b.cwd])
  assert.equal(await page.evaluate(() => window.fixture.launches.at(-1).permission), null)
  await send(sidebar, 'drop', [a.cwd])
  await page.waitForFunction(
    (text) => document.querySelector('.composer textarea')?.value === text,
    draft,
  )
  assert.equal(await page.evaluate(() => window.fixture.starts), 2)
  await checkNotifications(page)
  assert.deepEqual(errors, [])
  await page.close()
}

async function checkNotifications(page) {
  const checks = await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const current = ui.app
    const other = ui.tabs.find((tab) => tab !== current)
    const { notices } = window.fixture
    const entries = []
    async function check(tab, kind) {
      tab.acknowledge()
      if (kind === 'done') tab.completeIfIdle('ready')
      else tab.report('action')
      await new Promise((resolve) => setTimeout(resolve, 0))
      await tab.delivery
      entries.push([tab.notice, notices.length, notices.every((n) => n.key === String(other.key))])
    }
    await check(current, 'done')
    await check(other, 'done')
    await check(other, 'action')
    current.setNotifyOtherChats(false)
    await check(other, 'done')
    await check(other, 'action')
    window.fixture.foreground = false
    await check(other, 'done')
    current.setNotifications(false)
    await check(other, 'action')
    return entries
  })
  assert.deepEqual(checks, [
    ['', 0, true],
    ['done', 1, true],
    ['action', 2, true],
    ['done', 2, true],
    ['action', 2, true],
    ['done', 3, true],
    ['action', 3, true],
  ])
}

const server = await createServer({
  cacheDir: '.qa/project-model-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  await projectSwitch(browser, server.resolvedUrls.local[0])
  console.log('Recent projects, hover, keyboard, narrow layout and default folder passed')
  await projectDrop(browser, server.resolvedUrls.local[0])
  console.log('Project drops, file paste in both editors, tab reuse and foreground notifications passed')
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
