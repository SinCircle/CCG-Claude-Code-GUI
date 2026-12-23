// Windows · node scripts/settings-smoke.mjs
// Exercise the real UI with an isolated in-memory configuration and no CLI process.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

function setup() {
  const files = {
    instructions: {
      'user/CLAUDE.md': 'Global instructions',
      'project/CLAUDE.md': 'Project instructions',
      'local/CLAUDE.local.md': null,
    },
    skills: {
      'project/test': '---\ndescription: Run project tests\n---\n',
      'user/review': '---\ndescription: Review proposed patches and check for regressions\n---\n',
    },
    memory: { 'project/MEMORY.md': '# Notes', 'project/decisions.md': '## Design' },
  }
  const prefs = {}
  const fixture = (window.fixture = { files, prefs, enabled: true })
  window.__TAURI_INTERNALS__ = {
    async invoke(command, args = {}) {
      const { kind, key, cwd, skill, original, content, value } = args
      if (command === 'cli_info') return { version: '2.1.353', path: 'mock', channel: 'latest' }
      if (command === 'check_cli_update') return '2.1.353'
      if (command === 'list_claude_files')
        return Object.entries(files[kind])
          .filter(([id]) => cwd || id.startsWith('user/'))
          .map(([key, text]) => {
            const [scope, name] = key.split('/')
            return {
              scope,
              name,
              key,
              exists: text !== null,
              path: (scope === 'user' ? '~/.claude/' : cwd + '/') + name,
              description: text?.match(/description: (.+)/)?.[1],
            }
          })
      if (command === 'read_claude_file') return files[kind][key]
      if (command === 'save_claude_file') {
        if ((files[kind][key] ?? null) !== original) throw 'conflict'
        files[kind][key] = content
        return
      }
      if (command === 'claude_preferences' || command === 'set_claude_preference') {
        const p = (prefs[cwd] ??= { skillOverrides: {}, autoMemoryEnabled: null })
        if (command === 'set_claude_preference') {
          if (skill === null) p.autoMemoryEnabled = value === null ? null : value === 'true'
          else if (value) p.skillOverrides[skill] = value
          else delete p.skillOverrides[skill]
        }
        return { ...structuredClone(p), projectMemoryOverride: cwd ? p.autoMemoryEnabled : null }
      }
      if (command === 'list_sessions') return []
    },
  }
}

const server = await createServer({
  cacheDir: '.qa/settings-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1070, height: 780 } })
  page.setDefaultTimeout(16000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.addInitScript(setup)
  await page.goto(base)
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    const app = ui.app
    window.fixture.app = app
    app.setLang('en')
    app.historyOpen = true
    app.control = async (req) => {
      if (req.subtype === 'mcp_toggle') window.fixture.enabled = req.enabled
      return {
        mcpServers: [
          {
            name: 'docs',
            status: window.fixture.enabled ? 'connected' : 'disabled',
            tools: [{ name: 'search_docs', description: 'secret' }],
            config: { token: 'secret' },
          },
          { name: 'workspace', status: 'failed' },
        ],
      }
    }
  })
  const settings = page.locator('.settings')
  const pick = (id) => settings.locator('[data-page="' + id + '"]').click()
  const shot = async (name) => {
    if (!process.env.CCG_SCREENSHOTS) return
    await page.waitForTimeout(350)
    await page.screenshot({ path: process.env.CCG_SCREENSHOTS + '/' + name + '.png' })
  }
  const button = (name) => settings.getByRole('button', { name, exact: true })
  const choice = (name) => settings.getByRole('combobox', { name, exact: true })
  const choose = async (name, option) => {
    await choice(name).click()
    await page.getByRole('option', { name: option, exact: true }).click()
    await page.getByRole('listbox').waitFor({ state: 'detached' })
  }
  const editor = settings.locator('textarea')
  const gear = page.locator('.history .settings-link')
  const sidebar = (selector) =>
    page.locator(selector).evaluate((nav) => {
      const search = nav.querySelector('.filter').getBoundingClientRect()
      const box = nav.getBoundingClientRect()
      return [box.width, search.x - box.x, search.y - box.y, search.width, search.height]
    })
  const historySearch = page.locator('.history .searchbox input')
  await historySearch.fill('abc')
  await page.keyboard.press('Control+k')
  await page.keyboard.type('xyz')
  assert.equal(await historySearch.inputValue(), 'xyz')
  await historySearch.press('Escape')
  assert.equal(await historySearch.inputValue(), '')
  await gear.click()
  await settings.locator('h1').waitFor()
  assert.ok((await gear.boundingBox()).y > 700)
  assert.equal(await page.locator('main[inert]').count(), 1)
  assert.deepEqual(await sidebar('.history'), await sidebar('.settings nav'))
  assert.equal(await settings.locator('details.notices').count(), 0)
  assert.equal(await settings.locator('.kernel').count(), 1)
  await shot('general')
  await pick('about')
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(await settings.locator('.app-version').innerText(), 'v' + version)
  assert.equal(await settings.locator('.kernel').count(), 0)
  await page.route('**/THIRD-PARTY-NOTICES.txt', (route) =>
    route.fulfill({ contentType: 'text/plain', body: 'CCG test notices' }),
  )
  await settings.locator('details.notices summary').click()
  assert.equal(await settings.locator('details.notices pre').innerText(), 'CCG test notices')
  await shot('about')
  await pick('memory')
  await settings.getByRole('switch', { name: 'Auto memory' }).waitFor()
  assert.equal(await settings.getByRole('combobox').count(), 0)
  assert.equal(await settings.locator('.file').count(), 0)
  await pick('instructions')
  await button('Edit Personal instructions · CLAUDE.md').waitFor()
  assert.equal(await settings.locator('.file').count(), 1)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  await page.evaluate(() => {
    const { app } = window.fixture
    app.cwd = 'D:/Notes'
    app.knownTrusted = true
    app.status = 'ready'
    app.view = 'chat'
    app.meta = { skills: ['test', 'calendar:sync'] }
  })
  const draft = page.locator('.composer textarea').first()
  await draft.fill('keep my draft')
  // No app shortcuts for quitting, hiding, or modified variants of Ctrl+K.
  const unhandled = await draft.evaluate((el) => {
    const plain = { bubbles: true, cancelable: true, ctrlKey: true }
    return [{ key: 'q' }, { key: 'w' }, { key: 'K', shiftKey: true }, { key: 'k', altKey: true }]
      .filter((keys) => el.dispatchEvent(new KeyboardEvent('keydown', { ...plain, ...keys })))
      .map(({ key }) => key)
  })
  assert.deepEqual(unhandled, ['q', 'w', 'K', 'k'])
  await page.keyboard.press('Control+,')
  const filter = settings.locator('nav .filter input')
  await filter.fill('MCP')
  await filter.press('Enter')
  await button('Tools for docs').click()
  assert.ok((await settings.textContent()).includes('search_docs'))
  assert.ok(!(await settings.textContent()).includes('secret'))
  await shot('servers')
  await settings.getByRole('switch', { name: 'Enable docs' }).click()
  await page.waitForFunction(() => !window.fixture.enabled)
  await pick('skills')
  await choice('Visibility · test').click()
  await shot('choice')
  await page.keyboard.press('Escape')
  await page.getByRole('listbox').waitFor({ state: 'detached' })
  await choose('Visibility · test', 'Manual only')
  await shot('skills')
  await choose('Settings scope', 'Global')
  await choose('Visibility · test', 'Hidden')
  await choose('Settings scope', 'This project')
  assert.equal(await choice('Visibility · test').getAttribute('value'), 'user-invocable-only')
  assert.equal(await page.evaluate(() => window.fixture.prefs[''].skillOverrides.test), 'off')
  await button('New skill').click()
  await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('example')
  await editor.fill('---\ndescription: Create an example\n---\n')
  await shot('editor')
  await editor.press('Control+s')
  await button('Edit example').waitFor()
  const saved = page.locator('.toast[role="status"]').filter({ hasText: /^\s*Saved\s*$/ })
  await saved.waitFor()
  await pick('instructions')
  await saved.waitFor({ state: 'detached' })
  await button('Create CLAUDE.local.md').click()
  await editor.fill('Local notes')
  await pick('memory')
  const discard = settings.getByRole('dialog', { name: 'Discard unsaved changes?' })
  await discard.waitFor()
  await shot('unsaved')
  await page.keyboard.press('Escape')
  await discard.waitFor({ state: 'detached' })
  assert.ok(await editor.evaluate((el) => document.activeElement === el))
  await pick('memory')
  await button('Keep editing').click()
  await discard.waitFor({ state: 'detached' })
  assert.equal(await editor.inputValue(), 'Local notes')
  await button('Save').click()
  await button('Edit CLAUDE.local.md').waitFor()
  await saved.waitFor()
  await shot('instructions')
  await pick('memory')
  const memory = settings.getByRole('switch', { name: 'Auto memory' })
  await memory.waitFor()
  assert.equal(await settings.getByRole('combobox').count(), 0)
  assert.equal(await memory.isChecked(), true)
  await memory.click()
  await page.waitForFunction(() => window.fixture.prefs[''].autoMemoryEnabled === false)
  assert.equal(await page.evaluate(() => window.fixture.prefs['D:/Notes'].autoMemoryEnabled), null)
  await pick('general')
  await page.evaluate(() => (window.fixture.prefs['D:/Notes'].autoMemoryEnabled = true))
  await pick('memory')
  await settings.locator('.override').waitFor()
  await shot('override')
  assert.equal(await memory.isChecked(), false)
  await memory.click()
  await page.waitForFunction(() => window.fixture.prefs[''].autoMemoryEnabled === true)
  assert.equal(await page.evaluate(() => window.fixture.prefs['D:/Notes'].autoMemoryEnabled), true)
  assert.equal(await settings.locator('.override').count(), 0)
  await button('Edit MEMORY.md').click()
  await editor.fill('# Changes')
  await page.evaluate(() => (window.fixture.files.memory['project/MEMORY.md'] = 'newer'))
  await button('Save').click()
  await settings.getByRole('alert').waitFor()
  assert.equal(await saved.count(), 0)
  assert.equal(await editor.inputValue(), '# Changes')
  assert.equal(await page.evaluate(() => window.fixture.files.memory['project/MEMORY.md']), 'newer')
  await editor.press('Escape')
  await button('Discard changes').click()
  await button('Edit MEMORY.md').waitFor()
  await shot('memory')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  assert.equal(await draft.inputValue(), 'keep my draft')
  assert.equal(await draft.evaluate((el) => document.activeElement === el), true)
  await page.keyboard.press('Control+,')
  for (const width of [800, 440]) {
    await page.setViewportSize({ width, height: 530 })
    await page.evaluate((w) => {
      window.fixture.app.setTheme(w === 440 ? 'dark' : 'light')
      window.fixture.app.setLang(w === 440 ? 'en' : 'zh')
    }, width)
    for (const id of ['general', 'keys', 'about', 'skills', 'instructions', 'memory', 'mcp']) {
      await pick(id)
      if (id === 'keys') {
        const keys = await settings.locator('.shortcut kbd').allTextContents()
        assert.ok(keys.some((key) => key.trim() === 'Ctrl ,'))
        assert.ok(keys.some((key) => key.trim() === 'Ctrl H'))
        assert.ok(!keys.some((key) => /^Ctrl [QW]$/.test(key.trim())))
      }
      await shot(id + width)
      assert.ok(
        await settings.locator('.settings-scroll').evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
        id + ' overflow at ' + width,
      )
    }
  }
  await page.locator('.settings-top .back').click()
  await settings.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1540, height: 890 })
  async function loadChat() {
    await page.reload()
    await page.evaluate(async () => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const app = ui.app
      app.setLang('en')
      app.status = 'ready'
      app.view = 'chat'
      app.cwd = 'D:/Notes'
      app.title = 'Appearance test'
      app.historyOpen = true
      app.events = [
        { type: 'user', message: { content: 'Prompt' } },
        { type: 'assistant', message: { content: 'Response' } },
      ]
    })
    await page.locator('.thread .prose').waitFor()
    await page.locator('.history .session.active').waitFor()
  }
  async function checkAppearance(width, size) {
    const layout = await page.locator('.surface').evaluate((surface) => {
      const read = (selector) => parseFloat(getComputedStyle(surface.querySelector(selector)).fontSize)
      return [
        surface.querySelector('.thread').offsetWidth,
        surface.querySelector('.composer').offsetWidth,
        read('.thread .prompt'),
        read('.thread .prose'),
      ]
    })
    assert.deepEqual(layout, [width, width, size, size])
  }
  await page.evaluate(() => {
    localStorage.setItem('cf:chatWidth', '5000')
    localStorage.setItem('cf:messageSize', 'NaN')
  })
  await loadChat()
  await checkAppearance(840, 14)
  await historySearch.fill('Appearance')
  await historySearch.press('ArrowDown')
  await page.locator('.session.pointed').waitFor()
  await historySearch.press('Escape')
  await gear.click()
  const selectedRow = (selector) =>
    page.locator(selector).evaluate((el) => {
      const style = getComputedStyle(el)
      return [el.offsetHeight, style.backgroundColor, style.borderRadius, style.font]
    })
  assert.deepEqual(
    await selectedRow('.history .session.active'),
    await selectedRow('.settings .section-link[aria-current]'),
  )
  for (const [width, size] of [
    [736, 13],
    [1040, 16],
  ]) {
    await settings.getByTitle(width + ' px', { exact: true }).click()
    await settings.getByTitle(size + ' px', { exact: true }).click()
    await checkAppearance(width, size)
  }
  await loadChat()
  await checkAppearance(1040, 16)
  assert.deepEqual(errors, [])
  console.log(
    'Settings navigation, MCP, skill scopes, file edits, conflicts, focus and responsive layout passed',
  )
} finally {
  await browser?.close()
  await server.close()
}
