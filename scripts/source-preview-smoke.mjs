// node scripts/source-preview-smoke.mjs [optional-preview.png]
// Exercise the real Markdown, sidebar and keyboard shortcuts in a clean headless
// profile. Only the native reader is simulated. No real files or clipboard.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const path = 'C:\\Users\\example\\My Notes\\中文资料\\示范课程-课堂讲义与练习（五）.tex'
const section = [
  '% 域扩张与中间域',
  '\\subsection{中间域}',
  '\\begin{definition}',
  '设 $F \\subseteq K \\subseteq E$，则称 $K$ 为中间域。',
  '\\end{definition}',
  '',
  '\\begin{example}',
  '取 $E=\\mathbb{Q}(\\sqrt{2},\\sqrt{3})$。',
  '令 $K=\\mathbb{Q}(\\sqrt{2})$，这是 $E$ 在 $\\mathbb{Q}$ 上的一个中间域。',
  '\\end{example}',
  '',
  '\\[ [E:F] = [E:K]\\,[K:F] \\]',
  '',
  '\\begin{proof}',
  '分别取两个扩张的基，考察所有基向量的乘积。',
  '\\end{proof}',
  '',
  '',
]
const tex = Array(50).fill(section.join('\r\n')).join('\r\n')
const markdown = '# Notes\n\n**Example**'
const log = 'entry\n'.repeat(12034) + 'end'
const server = await createServer({
  cacheDir: '.qa/source-preview-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1240, height: 740 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.goto(base)
  page.setDefaultTimeout(12000)
  await page.evaluate(
    async ({ path, files }) => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const app = ui.app
      app.view = 'chat'
      app.status = 'ready'
      app.cwd = 'D:/Notes'
      app.theme = 'light'
      window.previewed = []
      window.openNote = async (path) => {
        files[path] = '# ' + path + '\n\nExample'
        await app.openDocument(path)
      }
      window.openPair = async (pdf) => {
        let finish
        files['late.ts'] = new Promise((resolve) => (finish = resolve))
        files['pages.pdf'] = { kind: 'pdf', content: pdf }
        const slow = app.openDocument('late.ts', 700)
        await app.openDocument('pages.pdf')
        finish('const x = 0\n'.repeat(900))
        await slow
      }
      window.__TAURI_INTERNALS__ = {
        invoke: async (key, { path }) => {
          if (key === 'document_directories') return []
          if (key !== 'preview_document' || !Object.hasOwn(files, path))
            throw new Error('Unexpected call ' + key + ' ' + path)
          window.previewed.push(path)
          const value = await files[path]
          return typeof value === 'string' ? { kind: 'text', path, content: value } : { ...value, path }
        },
      }
      const text =
        `定义见 [${path.split('\\').at(-1)}:723](<${path}:723>)。另见 [例子](<${path}#L34-L40>)。\n\n` +
        '[notes.md:3](./notes.md:3) 和 [output.txt:12035](./output.txt:12035)。'
      app.events = [
        { type: 'user', message: { role: 'user', content: '中间域的定义在哪里？' } },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } },
      ]
    },
    { path, files: { [path]: tex, './notes.md': markdown, './output.txt': log } },
  )
  const view = page.locator('[id^="view-document-"]:not([hidden])')
  const body = view.locator('.body.code')
  const code = body.locator('.document-source.syntax')
  const link = (line) => page.locator('.thread .prose .file-link[data-file-line="' + line + '"]')
  const targetStyle = () =>
    code.evaluate((source) => {
      const marker = source.querySelector('.line-number.current, .line-number[data-located]')
      const label = getComputedStyle(marker, marker.dataset.located ? '::after' : '::before')
      const stripe = getComputedStyle(source, '::before')
      const y = marker.getBoundingClientRect().top + (parseFloat(label.top) || 0)
      const start = source.getBoundingClientRect().top + parseFloat(stripe.top)
      return {
        aligned: Math.abs(y - start) <= 1 && label.height === stripe.height,
        fill: stripe.backgroundColor,
        gutter: label.backgroundColor,
        ink: label.color,
        rail: label.boxShadow,
      }
    })
  async function checkTarget() {
    const target = await targetStyle()
    assert.ok(target.aligned)
    assert.equal(target.fill, target.gutter)
    assert.notEqual(target.rail, 'none')
    // Changing the workspace accent must leave all three gold cues intact.
    await code.evaluate((el) => {
      el.style.setProperty('--accent', '#2064cb')
      el.style.setProperty('--accent-text', '#174a92')
    })
    assert.deepEqual(await targetStyle(), target)
    await code.evaluate((el) => {
      el.style.removeProperty('--accent')
      el.style.removeProperty('--accent-text')
    })
    return target
  }
  const visibleLine = async (line) => {
    await page.waitForFunction((line) => {
      const body = document.querySelector('[id^="view-document-"]:not([hidden]) .body.code')
      const source = body?.querySelector('.document-source.syntax')
      const current = source?.querySelector('.line-number.current')
      if (source?.dataset.targetLine !== line || current?.dataset.line !== line) return false
      const row = current.getBoundingClientRect()
      const area = body.getBoundingClientRect()
      const stripe = getComputedStyle(source, '::before')
      return (
        row.top >= area.top - 1 &&
        row.bottom <= area.top + body.clientHeight + 1 &&
        Math.abs(parseFloat(stripe.top) + source.getBoundingClientRect().top - row.top) <= 1 &&
        parseFloat(stripe.height) >= row.height - 1
      )
    }, String(line))
    assert.equal(await code.locator('.line-number.current').count(), 1)
  }
  const first = link(723)
  await first.locator('.reference-icon svg.ccg-file-tex').waitFor()
  assert.equal(await first.innerText(), path.split('\\').at(-1) + ':723')
  assert.equal(await first.getAttribute('data-file-path'), path)
  await first.click()
  const keyword = code.locator('.hljs-keyword').first()
  await keyword.waitFor()
  await visibleLine(723)
  const lightTarget = await checkTarget()
  assert.ok(await body.evaluate((el) => el.scrollTop > 0))
  assert.equal(await code.textContent(), tex)
  if (process.argv[2]) await view.screenshot({ path: process.argv[2], animations: 'disabled' })

  await code.locator('.line-number[data-line="724"]').click()
  await visibleLine(724)
  await page.keyboard.press('Control+g')
  const input = view.locator('.tools input:focus')
  await input.fill('480')
  await input.press('Enter')
  await visibleLine(480)
  const wrap = view.locator('.wrap-toggle')
  await wrap.click()
  await view.locator('.document-source.wrap').waitFor()
  await visibleLine(480)
  const color = () => keyword.evaluate((el) => getComputedStyle(el).color)
  const light = await color()
  await page.evaluate(async () => {
    const { ui } = await import('/src/lib/session.svelte.ts')
    ui.app.theme = 'dark'
  })
  await page.locator('html.dark').waitFor()
  assert.notEqual(await color(), light)
  await visibleLine(480)
  const darkTarget = await checkTarget()
  assert.notEqual(darkTarget.ink, lightTarget.ink)
  assert.notEqual(darkTarget.fill, lightTarget.fill)
  await wrap.click()
  await visibleLine(480)
  assert.equal(await code.textContent(), tex)

  assert.equal(await link(34).innerText(), '例子')
  assert.equal(await link(34).getAttribute('title'), path + '#L34-L40')
  await link(34).locator('.reference-icon svg.ccg-file-tex').waitFor()
  await link(34).click({ button: 'right' })
  await page.locator('.context-menu [data-action=preview-file]').click()
  await visibleLine(34)
  await link(3).click()
  await visibleLine(3)
  assert.equal(await code.textContent(), markdown)
  await link(12035).click()
  await code.locator('.line-number').first().waitFor()
  await page.waitForFunction(() => {
    const body = document.querySelector('[id^="view-document-"]:not([hidden]) .body.code')
    const source = body?.querySelector('.document-source')
    return (
      source?.dataset.targetLine === '12035' &&
      body.scrollHeight - body.scrollTop - body.clientHeight <= 1
    )
  })
  assert.ok((await code.locator('.line-number').count()) < 100)
  await code.locator('.line-number[data-located="12035"]').waitFor({ state: 'attached' })
  assert.deepEqual(await targetStyle(), darkTarget)
  await page.keyboard.press('Control+g')
  await input.fill('513')
  await input.press('Enter')
  await code.locator('.line-number[data-located="513"]').waitFor({ state: 'attached' })
  assert.equal(await code.locator('.line-number[data-located]').count(), 1)
  assert.deepEqual(await targetStyle(), darkTarget)
  assert.equal(await code.textContent(), log)
  assert.deepEqual(await page.evaluate(() => window.previewed), [
    path,
    path,
    './notes.md',
    './output.txt',
  ])
  const tabs = page.locator('aside [role=tablist]')
  const documents = tabs.locator('[role=tab][id^="tab-document-"]')
  const selected = tabs.locator('[aria-selected=true]')
  assert.equal(await documents.count(), 3)
  const currentFile = async (name) => {
    assert.equal(await selected.getAttribute('title'), name)
    assert.equal(await selected.getAttribute('aria-controls'), await view.getAttribute('id'))
    assert.equal(await page.locator('aside .expand-panel').count(), 1)
  }
  await currentFile('./output.txt')
  await documents.first().click()
  await visibleLine(34)
  await wrap.click()
  await visibleLine(34)
  const scroll = await body.evaluate((el) => (el.scrollTop = 1750))
  await documents.nth(1).click()
  assert.equal(await code.textContent(), markdown)
  await view.locator('.tools button:not(.icon)').click()
  await view.locator('h1').waitFor()
  await page.keyboard.press('Control+g')
  assert.equal(await page.locator('aside .line-jump input:focus').count(), 0)
  await documents.first().click()
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true')
  assert.equal(await body.evaluate((el) => el.scrollTop), scroll)
  await page.keyboard.press('Control+b')
  await page.locator('aside').waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+b')
  await view.waitFor()
  assert.equal(await body.evaluate((el) => el.scrollTop), scroll)
  await documents.nth(1).click()
  await view.locator('h1').waitFor()
  assert.equal(await page.evaluate(() => window.previewed.length), 4)
  await first.click()
  await visibleLine(723)
  assert.equal(await documents.count(), 3)
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true')
  await page.setViewportSize({ width: 860, height: 700 })
  await page.evaluate(async () => {
    await window.openNote('D:/Notes/Physics/outline.md')
    await window.openNote('D:/Notes/Algebra/outline.md')
  })
  const menu = page.getByRole('combobox', { name: 'All tabs' })
  await menu.waitFor()
  await view.locator('h1').filter({ hasText: 'Algebra' }).waitFor()
  const visibleTab = async () =>
    page.waitForFunction(() => {
      const list = document.querySelector('aside [role=tablist]')
      const rect = list.getBoundingClientRect()
      const active = list.querySelector('.tab.active').getBoundingClientRect()
      return active.left >= rect.left - 1 && active.right <= rect.right + 1
    })
  await visibleTab()
  await currentFile('D:/Notes/Algebra/outline.md')
  assert.equal(await documents.count(), 5)
  assert.equal(await selected.getAttribute('aria-label'), 'outline.md · Algebra')
  if (process.argv[3])
    await page.locator('aside').screenshot({ path: process.argv[3], animations: 'disabled' })
  await menu.click()
  await page.getByRole('option', { name: 'outline.md · Physics' }).click()
  await currentFile('D:/Notes/Physics/outline.md')
  await visibleTab()
  await page.keyboard.press('Home')
  await currentFile(path)
  await visibleTab()
  await page.keyboard.press('ArrowLeft')
  await currentFile('D:/Notes/Algebra/outline.md')
  await visibleTab()
  const offset = await tabs.evaluate((el) => el.scrollLeft)
  await tabs.hover()
  await page.mouse.wheel(0, -120)
  await page.waitForFunction(
    (x) => document.querySelector('aside [role=tablist]').scrollLeft < x,
    offset,
  )
  await documents.nth(2).click({ button: 'middle' })
  await currentFile('D:/Notes/Algebra/outline.md')
  assert.equal(await documents.count(), 4)
  await selected.press('Delete')
  await currentFile('D:/Notes/Physics/outline.md')
  assert.equal(await selected.getAttribute('aria-label'), 'outline.md')
  await page.locator('aside .open-question').click()
  await page.locator('#view-question:not([hidden])').waitFor()
  await page.locator('[data-close=question]').click()
  await currentFile('D:/Notes/Physics/outline.md')
  const blank = await browser.newPage()
  await blank.setContent('<p style="break-after:page">First page</p><p>Second page</p>')
  const pdf = await blank.pdf()
  await blank.close()
  await page.evaluate((data) => window.openPair(data), pdf.toString('base64'))
  await currentFile('pages.pdf')
  await view.locator('.sheet canvas').first().waitFor()
  await view.locator('.pages button').last().click()
  await view.getByText('125%', { exact: true }).waitFor()
  const pdfArea = view.locator('.pdf-scroll')
  await pdfArea.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await view.locator('.pages span').filter({ hasText: '2 / 2' }).waitFor()
  await documents.nth(3).click()
  await currentFile('late.ts')
  await visibleLine(700)
  await page.keyboard.press('Control+w')
  await currentFile('pages.pdf')
  await view.getByText('125%', { exact: true }).waitFor()
  await view.locator('.pages span').filter({ hasText: '2 / 2' }).waitFor()
  assert.ok(await pdfArea.evaluate((el) => el.scrollTop > 0))
  await page.keyboard.press('Control+w')
  await currentFile('D:/Notes/Physics/outline.md')
  for (let i = 3; i > 0; i--) await page.locator('aside .tab.active .close-tab').click()
  await page.locator('aside').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log(
    'Source links, line navigation, wrapping, tab state, overflow, keyboard, close and restore OK',
  )
} finally {
  await browser?.close()
  await server.close()
}
