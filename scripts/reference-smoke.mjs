// Windows · node scripts/reference-smoke.mjs
// Exercise the real editor and sidebar without touching the desktop or clipboard.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  cacheDir: '.qa/reference-vite',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1240, height: 740 },
    reducedMotion: 'no-preference',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
  await page.goto(base)
  page.setDefaultTimeout(12000)
  const id = '17bd9fb9-d7bd-4229-8e19-91b597e77614'
  const folder = 'C:\\Users\\dev\\Desktop\\tmp\\sample-media\\'
  const decks = ['./输出/汇报 终稿.pptx', 'D:\\资料\\.drafts\\_导出\\汇报 终稿.pptx']
  await page.evaluate(
    async ({ id, folder, decks }) => {
      const { ui } = await import('/src/lib/session.svelte.ts')
      const app = ui.app
      app.view = 'chat'
      app.status = 'ready'
      app.historyOpen = true
      app.cwd = 'D:/Notes'
      const source = { id, title: '上周 [图表] / 结论', cwd: app.cwd, updated: Date.now() }
      window.openedFolders = []
      window.openedFiles = []
      window.openedWeb = []
      window.historyReads = 0
      window.directoryChecks = []
      window.imageReads = []
      window.__TAURI_INTERNALS__ = {
        invoke: async (key, params) => {
          if (key === 'list_sessions') {
            window.historyReads++
            return [source]
          }
          if (key === 'inline_image') {
            window.imageReads.push(params.path)
            const image = document.createElement('canvas')
            image.width = image.height = 16
            return image.toDataURL()
          }
          if (key === 'document_directories') {
            window.directoryChecks.push(params)
            return ['D:\\Download', './资料']
          }
          if (key === 'preview_document' && params.path === 'D:\\Download')
            return { kind: 'directory', path: params.path, content: '' }
          if (key === 'session_reference' && params.id === id) return 'D:/Project data/' + id + '.jsonl'
          if (key === 'open_directory') return window.openedFolders.push(params)
          if (key === 'open_document') return window.openedFiles.push(params)
          if (key === 'open_link') return window.openedWeb.push(params.url)
          throw new Error('Unexpected call ' + key)
        },
      }
      await app.refresh()
      app.events = [
        { type: 'user', message: { role: 'user', content: 'Review' } },
        {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [
              {
                type: 'text',
                text:
                  '需要核对这段话。\n\n找到了：**Example Studio（现名 Example Media）**的动画。见 [notes.md](notes.md)。\n\n' +
                  '存到 [sample-media](<' +
                  folder.replaceAll('\\', '\\\\') +
                  '>)。见《[代数.PDF](代数.PDF)》、[讲义.docx](讲义.docx)、[公式.tex](公式.tex)和[摘录.txt](摘录.txt)。\n\n' +
                  '[Download](D:\\Download)、[资料](./资料)、[README](./README)、[Download](D:\\Download)。\n\n' +
                  '17/18（6.3 刚发布）、notes.md、D:\\Notes\\.config\\_tmp\\sample.pdf、`./README`、`src/main.ts:12`。\n\n' +
                  '来源：([https://example.org/notice/2/840/view](https://example.org/notice/2/840/view))，同页还有其他版本。\n\n' +
                  '原文：(https://example.org/notice/2/840/view)，同页还有其他版本。\n\n' +
                  '| 文件 | 版本 |\n| --- | --- |\n' +
                  decks.map((path, i) => '| [汇报 终稿.pptx](<' + path + '>) | ' + i + ' |').join('\n'),
              },
            ],
          },
        },
      ]
      const data = document.createElement('canvas').toDataURL()
      app.draft = {
        text: '看@"资料/代数.PDF"[Image #1]和[Image #2]',
        files: [
          { path: 'D:/测试/封面 图.png', name: '封面 图.png', data },
          { name: 'image.png', data },
        ],
      }
      window.app = app
      window.opened = []
      app.choose = async (row) => window.opened.push(row.id)
    },
    { id, folder, decks },
  )
  const area = page.locator('.composer textarea')
  const mirror = page.locator('.composer .mirror')
  const row = page.locator('.history [data-session-id="' + id + '"]')
  await row.waitFor()
  const heading = page.locator('.history .heading')
  assert.equal(await heading.locator('.lucide-rotate-cw').count(), 0)
  assert.equal(await heading.locator('button:last-child.filter-toggle').count(), 1)
  const reads = await page.evaluate(() => historyReads)
  await page.keyboard.press('F5')
  await page.waitForFunction((previous) => historyReads > previous, reads)
  await page.locator('.history .items[aria-busy="false"]').waitFor()
  await mirror.waitFor()
  assert.equal(await area.inputValue(), await mirror.textContent())
  assert.equal(await mirror.locator('.reference-icon svg').count(), 3)
  assert.match(await area.inputValue(), /代数\.PDF.*封面 图\.png.*image-2/)
  await mirror.locator('.reference-icon svg.ccg-file-pdf').waitFor()
  const prose = page.locator('.thread .prose')
  const unlinked = prose.locator('p').filter({ hasText: '18（6.3 刚发布' })
  assert.equal(
    await unlinked.innerText(),
    '17/18（6.3 刚发布）、notes.md、D:\\Notes\\.config\\_tmp\\sample.pdf、./README、src/main.ts:12。',
  )
  assert.equal(await unlinked.locator('a,button,svg,img').count(), 0)
  assert.deepEqual(await unlinked.locator('code').allTextContents(), ['./README', 'src/main.ts:12'])
  for (const [name, glyph] of [
    ['notes.md', 'ccg-file-markdown'],
    ['代数.PDF', 'ccg-file-pdf'],
    ['讲义.docx', 'ccg-file-word'],
    ['公式.tex', 'ccg-file-tex'],
    ['摘录.txt', 'lucide-file-text'],
  ]) {
    const link = prose.locator(`[data-file-path="${name}"]`)
    await link.locator('.reference-icon svg.' + glyph).waitFor()
    assert.equal(await link.innerText(), name)
    assert.equal(await link.textContent(), name)
  }
  // Selection cannot split a single inline border at the icon/text boundary.
  await page.mouse.move(1, 1)
  for (const link of [
    prose.locator('td .file-link').first(),
    prose.locator('[data-file-path="代数.PDF"]'),
  ]) {
    const underline = () =>
      link.locator('.reference-label').evaluate((el) => {
        const style = getComputedStyle(el)
        return [style.borderBottomStyle, style.borderBottomWidth, style.borderBottomColor]
      })
    const normal = await underline()
    assert.deepEqual(normal.slice(0, 2), ['solid', '1px'])
    await link.evaluate((el) => getSelection().selectAllChildren(el))
    await link.locator('[data-selected]').waitFor()
    assert.deepEqual(await underline(), normal)
    assert.equal(await page.evaluate(() => getSelection().toString()), await link.textContent())
    await page.evaluate(() => getSelection().removeAllRanges())
    await link.locator('[data-selected]').waitFor({ state: 'detached' })
  }
  // Identical labels in a summary table must open their own files, even across projects.
  const slides = prose.locator('td .file-link')
  for (const [i, path] of decks.entries()) {
    const link = slides.nth(i)
    assert.equal(await link.innerText(), '汇报 终稿.pptx')
    assert.equal(await link.getAttribute('title'), path)
    await link.click()
  }
  assert.deepEqual(
    await page.evaluate(() => window.openedFiles),
    decks.map((path) => ({ cwd: 'D:/Notes', path })),
  )
  const directory = prose.locator('.file-link:has(.lucide-folder)').first()
  assert.equal(await directory.innerText(), folder.split('\\').at(-2))
  assert.equal(await directory.getAttribute('title'), folder)
  await directory.click()
  assert.deepEqual(await page.evaluate(() => window.openedFolders), [{ cwd: 'D:/Notes', path: folder }])
  assert.equal(await page.locator('[id^="tab-document-"]').count(), 0)
  await directory.click({ button: 'right' })
  await page.locator('.context-menu [data-action=open-folder]').waitFor()
  assert.equal(await page.locator('.context-menu [data-action=preview-file]').count(), 0)
  await page.keyboard.press('Escape')
  await page.locator('.context-menu').waitFor({ state: 'detached' })
  const folders = prose.locator('[data-directory] .lucide-folder')
  await folders.nth(2).waitFor()
  assert.deepEqual(await page.evaluate(() => window.directoryChecks), [
    { cwd: 'D:/Notes', paths: ['D:\\Download', './资料', './README'] },
  ])
  assert.equal(await prose.locator('[data-file-path="./README"] .lucide-file').count(), 1)
  const download = prose.locator('[data-directory]').first()
  assert.equal(await download.innerText(), 'Download')
  assert.equal(await download.getAttribute('data-file-path'), 'D:\\Download')
  await download.click()
  assert.deepEqual(await page.evaluate(() => window.openedFolders.at(-1)), {
    cwd: 'D:/Notes',
    path: 'D:\\Download',
  })
  await download.click({ button: 'right' })
  await page.locator('.context-menu [data-action=open-folder]').waitFor()
  await page.keyboard.press('Escape')
  const links = await page.evaluate(async () => {
    const { enhance } = await import('/src/lib/fold/markdown.ts')
    const body = document.createElement('div')
    const text =
      '看[代数.PDF](资料/代数.PDF)、[main.ts](src/main.ts)、[文档](https://example.org/guide.pdf)、' +
      '[样本](<D:\\Notes\\样本\\\\>)、[docs](./docs/)。' +
      '\n\n<svg onload="alert(1)"></svg> [无效](javascript:alert(1))'
    const state = enhance(body, { text, lang: 'zh', streaming: true })
    const icons = [...body.querySelectorAll('.reference-icon svg')]
    for (let i = 1; i <= 10; i++)
      state.update({ text: text + 'x'.repeat(i), lang: 'zh', streaming: true })
    const result = {
      text: body.firstElementChild.textContent,
      paths: [...body.querySelectorAll('[data-file-path]')].map((el) => [el.dataset.filePath, el.title]),
      types: icons.map((el) => [...el.classList].at(-1)),
      stable: icons.every((el, i) => el === body.querySelectorAll('svg')[i]),
      same: icons[0]?.isEqualNode(document.querySelector('.mirror .reference-icon svg')),
      unsafe: body.querySelectorAll('svg:not(.reference-icon svg), [onload], a:not([href^="https:"])')
        .length,
    }
    state.destroy()
    return result
  })
  assert.equal(links.text, '看代数.PDF、main.ts、文档、样本、docs。')
  assert.deepEqual(
    links.paths,
    ['资料/代数.PDF', 'src/main.ts', 'D:\\Notes\\样本\\', './docs/'].map((p) => [p, p]),
  )
  assert.deepEqual(links.types, [
    'ccg-file-pdf',
    'lucide-file-code',
    'lucide-globe',
    'lucide-folder',
    'lucide-folder',
  ])
  assert.ok(links.stable && links.same)
  assert.equal(links.unsafe, 0)
  // Leave room for the globe alone. It must move with the URL, even when
  // the URL itself needs more than one line.
  const web = prose.locator('a.file-link')
  assert.equal(await web.count(), 1)
  assert.equal(await web.innerText(), 'https://example.org/notice/2/840/view')
  assert.equal(await web.getAttribute('href'), await web.innerText())
  assert.equal(await web.locator('.lucide-globe').count(), 1)
  const plain = prose.locator('p').filter({ hasText: '原文：' })
  assert.equal(await plain.locator('a,button,svg').count(), 0)
  assert.equal(
    await plain.innerText(),
    '原文：(https://example.org/notice/2/840/view)，同页还有其他版本。',
  )
  const wrapped = await web.evaluate((link) => {
    const paragraph = link.closest('p')
    const range = document.createRange()
    range.selectNodeContents(link.querySelector('.reference-label').lastChild)
    const results = ['8em', '20em'].map((width) => {
      paragraph.style.width = width
      const icon = link.querySelector('svg').getBoundingClientRect()
      const text = range.getClientRects()[0]
      const center = (icon.top + icon.bottom) / 2
      return (
        center >= text.top && center <= text.bottom && paragraph.scrollWidth <= paragraph.clientWidth
      )
    })
    paragraph.style.width = ''
    return results
  })
  assert.deepEqual(wrapped, [true, true])
  const p = page.locator('.thread .prose p').first()
  assert.equal(
    await page.locator('.thread .prose strong').innerText(),
    'Example Studio（现名 Example Media）',
  )
  const sources = await p.evaluate(async (first) => {
    const { quoteSource } = await import('/src/lib/quoteSource.ts')
    const bold = first.nextElementSibling.querySelector('strong')
    const range = document.createRange()
    range.selectNodeContents(bold)
    const phrase = quoteSource(range)
    range.setStart(first, 0)
    return [phrase, quoteSource(range)]
  })
  assert.match(
    sources[0],
    /assistant reply .*paragraph 2 .*preceded by “找到了：” .*followed by “的动画。见 notes.md。”.*/,
  )
  assert.match(sources[1], /paragraphs 1–2/)
  await p.evaluate((el) => {
    window.getSelection().selectAllChildren(el)
    const { x, y } = el.getBoundingClientRect()
    el.dispatchEvent(
      new MouseEvent('contextmenu', { clientX: x + 4, clientY: y + 5, bubbles: true, cancelable: true }),
    )
  })
  const actions = page.locator('.context-menu:has([data-action=quote]) [data-action]')
  await actions.first().waitFor()
  assert.deepEqual(
    await actions.evaluateAll((buttons) => buttons.slice(0, 2).map((button) => button.dataset.action)),
    ['quote', 'copy'],
  )
  await actions.first().click()
  const before = await page.evaluate(() => app.draft.text)
  const origin = 'Main chat · assistant reply · after user request “Review” · paragraph 1'
  assert.equal(
    before,
    '看@"资料/代数.PDF"[Image #1]和[Image #2] [Quoted from ' +
      origin +
      ']\n> 需要核对这段话。\n[/quote] ',
  )
  assert.ok(!(await area.inputValue()).includes('>'))
  assert.equal(await area.inputValue(), await mirror.textContent())
  const quote = mirror.locator('[data-quote-ref]')
  assert.equal(await quote.getAttribute('title'), origin + '\n需要核对这段话。')
  assert.equal(await quote.locator('.lucide-quote').count(), 1)
  assert.equal(await area.evaluate((el) => el === document.activeElement), true)
  assert.equal(await page.evaluate(() => app.draft.files.length), 2)
  const drag = async (cancel = false) => {
    const from = await row.boundingBox()
    const to = await area.boundingBox()
    await page.mouse.move(from.x + 10, from.y + 14)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width * 0.76, to.y + 10, { steps: 10 })
    await page.locator('.composer[data-session-drop]').waitFor()
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.locator('.session-ghost').waitFor({ state: 'detached' })
  }
  await drag(true)
  assert.equal(await page.evaluate(() => app.draft.text), before)
  await drag()
  await mirror.locator('mark').nth(4).waitFor()
  assert.equal(await area.inputValue(), await mirror.textContent())
  assert.match(await area.inputValue(), /上周 \[图表\] \/ 结论/)
  assert.deepEqual(await page.evaluate(() => opened), [])
  const raw = await page.evaluate(() => app.draft.text)
  assert.ok(raw.startsWith(before) && raw.includes(id + '.jsonl'))
  const referenceStyle = (locator) =>
    locator.first().evaluate((el) => {
      const css = getComputedStyle(el.querySelector('.reference-label'))
      const icon = el.querySelector('.reference-icon svg').getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(el)
      range.setStartAfter(el.querySelector('.reference-icon'))
      const label = range.getBoundingClientRect()
      return {
        line: [css.borderBottomStyle, css.borderBottomWidth, css.display],
        left: icon.left - el.getBoundingClientRect().left,
        center: (icon.top + icon.bottom - label.top - label.bottom) / 2,
        height: icon.height / parseFloat(css.fontSize),
        gap: label.left - icon.right,
      }
    })
  const draftStyle = await referenceStyle(mirror.locator('mark[data-image]'))
  await page.evaluate(async () => {
    const { messageFor } = await import('/src/lib/claude.ts')
    app.events = [
      ...app.events,
      { ...messageFor(app.draft, crypto.randomUUID(), ''), ccgImageNames: ['封面 图.png', undefined] },
    ]
  })
  const last = page.locator('.prompt').last()
  await last.locator('[data-session-ref]').click()
  assert.equal(await last.locator('.reference-icon svg').count(), 5)
  const pdf = last.locator('[data-file-path="资料/代数.PDF"]')
  assert.equal(await pdf.locator('.reference-icon svg.ccg-file-pdf').count(), 1)
  assert.equal(await pdf.textContent(), '代数.PDF')
  assert.equal(await last.innerText(), await last.textContent())
  assert.deepEqual(draftStyle.line.slice(0, 3), ['solid', '1px', 'inline'])
  assert.ok(
    Math.abs(draftStyle.left) < 1 && Math.abs(draftStyle.center) <= 1,
    JSON.stringify(draftStyle),
  )
  assert.ok(draftStyle.gap >= 0 && draftStyle.height > 0.8)
  for (const ref of [
    last.locator('.file-link[data-image]'),
    last.locator('.file-link[data-quote-ref]'),
    pdf,
    prose.locator('[data-file-path="代数.PDF"]'),
  ]) {
    const style = await referenceStyle(ref)
    assert.deepEqual(style.line, draftStyle.line)
    assert.ok(Math.abs(style.height - draftStyle.height) < 0.02)
    for (const key of ['left', 'center', 'gap'])
      assert.ok(Math.abs(style[key] - draftStyle[key]) <= 1, JSON.stringify({ style, draftStyle }))
  }
  const image = last.locator('[data-image-ref]').last()
  const bounds = await image.boundingBox()
  const middle = bounds.y + bounds.height / 2
  const viewer = page.locator('dialog.image-viewer[open]')
  const selectedIcon = image.locator('.reference-icon[data-selected]')
  // The dialog takes focus on release, so check the press itself for a flash.
  for (const x of [bounds.x + bounds.width * 0.65, bounds.x + 6]) {
    await page.mouse.move(x, middle)
    await page.mouse.down()
    assert.equal(await page.evaluate(() => getSelection().isCollapsed), true)
    await page.mouse.up()
    await viewer.waitFor()
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    assert.equal(await selectedIcon.count(), 0)
  }

  // A drag selects the entire reference, even when released inside the label.
  for (const end of [bounds.x + bounds.width / 2, bounds.x - 12]) {
    await page.mouse.move(bounds.x + bounds.width - 7, middle)
    await page.mouse.down()
    await page.mouse.move(end, middle, { steps: 8 })
    await page.mouse.up()
    await selectedIcon.waitFor()
    assert.equal(await page.evaluate(() => getSelection().toString()), 'image-2')
    assert.equal(await viewer.count(), 0)
  }
  // Chromium reports only the label as text, but the icon shares the highlight.
  assert.ok(
    await selectedIcon.evaluate(
      (el) =>
        getComputedStyle(el).backgroundColor ===
        getComputedStyle(el.parentElement, '::selection').backgroundColor,
    ),
  )
  await page.evaluate(() => getSelection().removeAllRanges())
  await selectedIcon.waitFor({ state: 'detached' })

  // Dragging an existing screenshot reuses its pixels, while a file or
  // folder link inserts its own path into the chosen editor only.
  const dragToInput = async (from, to) => {
    await from.hover()
    await page.mouse.down()
    await to.hover({ force: true })
    await page.locator('[data-file-drop]').waitFor()
    await page.mouse.up()
    await page.locator('[data-file-drop]').waitFor({ state: 'detached' })
    assert.equal(await viewer.count(), 0)
  }
  const oldDraft = await page.evaluate(() => JSON.stringify(app.draft))
  await dragToInput(image, area)
  await page.waitForFunction(() => app.draft.files.length === 3)
  assert.equal(await page.evaluate(() => app.draft.files[2].data === app.draft.files[1].data), true)
  await page.evaluate((draft) => {
    app.draft = JSON.parse(draft)
    app.side = 'question'
  }, oldDraft)
  const otherEditor = page.locator('.side-chat textarea')
  await otherEditor.waitFor()
  await dragToInput(pdf, otherEditor)
  assert.equal(await page.evaluate(() => app.sideDraft), '@"资料/代数.PDF" ')
  assert.equal(await page.evaluate(() => JSON.stringify(app.draft)), oldDraft)
  await page.evaluate(() => {
    app.sideDraft = ''
    app.side = ''
  })
  await otherEditor.waitFor({ state: 'detached' })

  const sent = last.locator('[data-quote-ref]')
  assert.equal(await sent.getAttribute('title'), origin + '\n需要核对这段话。')
  await sent.click()
  assert.equal(await sent.getAttribute('aria-expanded'), 'true')
  await sent.click()
  assert.deepEqual(await page.evaluate(() => opened), [id])
  await row.click()
  assert.deepEqual(await page.evaluate(() => opened), [id, id])
  // An overlay sidebar makes the workspace inert until a successful drop.
  await page.setViewportSize({ width: 735, height: 740 })
  await page.locator('.workspace[inert]').waitFor()
  await drag()
  await mirror.locator('mark').nth(5).waitFor()
  await page.locator('.history').waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => opened), [id, id])
  await page.evaluate(() => {
    app.events = []
  })
  await page.locator('.welcome img').waitFor()
  await page.waitForTimeout(250)
  const motion = await page.evaluate(async () => {
    const box = document.querySelector('.welcome img').getBoundingClientRect()
    app.events = [{ type: 'user', message: { role: 'user', content: 'New message' } }]
    const d = []
    for (let i = 0; i < 32; i++) {
      await new Promise(requestAnimationFrame)
      const mark = document.querySelector('.welcome img')
      if (!mark) break
      const rect = mark.getBoundingClientRect()
      d.push(Math.abs(box.x - rect.x) + Math.abs(box.y - rect.y))
    }
    return d
  })
  assert.ok(motion.length && Math.max(...motion) < 2, JSON.stringify(motion))
  // Synthetic paste, no access to the Windows clipboard.
  const pasteText = (target, text, plain = false) =>
    target.evaluate(
      (el, { text, plain }) => {
        const data = new DataTransfer()
        data.setData('text/plain', text)
        if (plain)
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'V', ctrlKey: true, shiftKey: true, bubbles: true }),
          )
        const allowed = el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        )
        if (plain) el.dispatchEvent(new KeyboardEvent('keyup', { key: 'V', bubbles: true }))
        return allowed
      },
      { text, plain },
    )
  // Hit the visible ink through the transparent mirror, including its icon,
  // rather than programmatically clicking a mark behind the textarea.
  const hit = async (mark, lastLine = false) => {
    const [x, y] = await mark.evaluate((node, lastLine) => {
      const rects = [...node.getClientRects()]
      const rect = lastLine ? rects.at(-1) : rects[0]
      return [rect.left + Math.min(6, rect.width / 2), rect.top + rect.height / 2]
    }, lastLine)
    await page.mouse.click(x, y)
  }
  const url = 'https://example.org/p/' + 'a'.repeat(60) + '?foo=1&ref=email#end'
  await area.fill('前后')
  await area.evaluate((el) => el.setSelectionRange(1, 1))
  assert.ok(await pasteText(area, url, true))
  assert.ok(!(await pasteText(area, url)))
  const webMark = mirror.locator('mark:has(.lucide-globe)')
  assert.equal(await webMark.getAttribute('title'), url)
  assert.equal(await area.inputValue(), await mirror.textContent())
  const linked = await page.evaluate(() => app.draft.text)
  await page.evaluate(() => {
    app.events = [{ type: 'user', message: { role: 'user', content: app.draft.text } }]
  })
  const sentPage = page.locator('.thread .prompt a.file-link')
  await sentPage.click()
  assert.deepEqual(await page.evaluate(() => openedWeb), [url])
  assert.equal(await page.evaluate(() => app.draft.text), linked)
  await hit(webMark)
  assert.equal(await area.inputValue(), '前 ' + url + ' 后')
  assert.deepEqual(await page.evaluate(() => openedWeb), [url])
  await page.keyboard.insertText('!')
  assert.equal(await page.evaluate(() => app.draft.text), '前 ' + url + '! 后')
  assert.equal(await mirror.count(), 0)
  await area.fill('')
  assert.ok(!(await pasteText(area, 'D:/one/a.ts\nD:/two/a.ts')))
  const marks = mirror.locator('mark')
  const rect = await marks.last().boundingBox()
  await page.mouse.move(rect.x + 4, rect.y + 8)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width - 4, rect.y + 8, { steps: 6 })
  await page.mouse.up()
  assert.equal(await marks.count(), 2)
  await hit(marks.last())
  assert.equal(await page.evaluate(() => app.draft.text), '@"D:/one/a.ts"\nD:/two/a.ts ')
  await hit(marks.first())
  assert.equal(await area.inputValue(), 'D:/one/a.ts\nD:/two/a.ts ')
  await page.evaluate((raw) => (app.draft.text = raw), raw)
  await hit(mirror.locator('mark:has(.lucide-message-square)'))
  assert.ok((await area.inputValue()).includes('D:/Project data/' + id + '.jsonl'))
  await hit(mirror.locator('mark[data-quote-ref]'))
  assert.ok((await area.inputValue()).includes('需要核对这段话。'))
  assert.equal(await mirror.locator('mark[data-quote-ref]').count(), 0)
  assert.equal(await page.evaluate(() => app.draft.files.length), 0)
  const excerpt = '第 1 行\n'.repeat(9) + '@"demo.ts"'
  await page.evaluate(() => {
    app.side = 'question'
  })
  const sideInput = page.locator('.side-chat textarea')
  const sideMark = page.locator('.side-chat .mirror mark')
  await sideInput.fill('')
  assert.ok(!(await pasteText(sideInput, url)))
  await hit(sideMark, true)
  assert.equal(await page.evaluate(() => app.sideDraft), url + ' ')
  await sideInput.fill('')
  assert.ok(!(await pasteText(sideInput, 'D:/docs/文档.docx')))
  await hit(sideMark)
  assert.equal(await sideInput.inputValue(), 'D:/docs/文档.docx ')
  await sideInput.fill('旁注')
  assert.ok(!(await pasteText(sideInput, excerpt)))
  await page.keyboard.insertText('追加')
  assert.equal(
    await page.evaluate(() => app.sideDraft),
    '旁注 [Quoted from Clipboard]\n> ' + excerpt.replaceAll('\n', '\n> ') + '\n[/quote] 追加',
  )
  assert.equal(await sideInput.inputValue(), await page.locator('.side-chat .mirror').textContent())
  await hit(sideMark)
  assert.equal(await page.evaluate(() => app.sideDraft), '旁注 ' + excerpt + ' 追加')
  assert.equal(await sideInput.inputValue(), '旁注 ' + excerpt + ' 追加')
  assert.equal(await sideMark.count(), 0)
  await page.evaluate(() => {
    app.sideDraft = ''
    app.side = ''
  })
  await area.fill('说明原文结尾')
  await area.evaluate((el) => el.setSelectionRange(2, 4))
  assert.ok(await pasteText(area, '一句话'))
  assert.ok(await pasteText(area, excerpt, true))
  assert.ok(!(await pasteText(area, excerpt)))
  assert.equal(await area.inputValue(), await mirror.textContent())
  assert.equal(await mirror.locator('[data-quote-ref]').count(), 1)
  await page.keyboard.insertText('补充')
  assert.equal(
    await page.evaluate(() => app.draft.text),
    '说明 [Quoted from Clipboard]\n> ' + excerpt.replaceAll('\n', '\n> ') + '\n[/quote] 补充结尾',
  )
  await area.fill('')
  await area.evaluate(async (el) => {
    const data = new DataTransfer()
    const blob = await new Promise((resolve) => document.createElement('canvas').toBlob(resolve))
    data.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  })
  await page.waitForFunction(() => app.draft.text === '[Image #1]')
  const token = '\u2007\u2007image-1 '
  assert.equal(await area.inputValue(), token)
  assert.equal(await area.evaluate((el) => el.selectionStart), token.length)
  assert.equal(await mirror.textContent(), token)
  await page.keyboard.insertText('说明')
  assert.equal(await area.inputValue(), token + '说明')
  assert.equal(await page.evaluate(() => app.draft.text), '[Image #1]说明')
  // A pending send or rewind has already captured the attachments. Keep
  // previews available without allowing the visible draft to diverge.
  const previews = page.locator('.composer .previews')
  for (const [lock, value] of Object.entries({
    connectingSend: { kind: 'prompt' },
    rewindPending: true,
  })) {
    await page.evaluate(([key, value]) => (app[key] = value), [lock, value])
    assert.equal(await area.isEditable(), false)
    assert.equal(await previews.locator('.remove').count(), 0)
    await previews.locator('.thumb').click()
    await page.locator('dialog.image-viewer[open] img').waitFor()
    await page.keyboard.press('Escape')
    await page.evaluate((key) => (app[key] = key === 'rewindPending' ? false : undefined), lock)
    await previews.locator('.remove').waitFor({ state: 'attached' })
    assert.equal(await area.inputValue(), token + '说明')
  }
  // A second drop can finish while the first batch is still reading.
  await page.evaluate(async () => {
    const { currentComposer, dropInto } = await import('/src/lib/composerDrop.ts')
    const data = document.createElement('canvas').toDataURL()
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = async (key, params) => {
      if (key !== 'image_data') return invoke(key, params)
      if (params.path === 'b.png') await new Promise((resolve) => (window.completeImage = resolve))
      return data
    }
    dropInto(currentComposer(), ['a.png', 'b.png'])
    while (!window.completeImage) await new Promise(requestAnimationFrame)
    dropInto(currentComposer(), ['c.png'])
  })
  assert.equal(await page.locator('.composer .bar .send').isDisabled(), true)
  await area.press('Enter')
  assert.equal(await page.evaluate(() => app.draft.text), '[Image #1]说明')
  await page.evaluate(() => window.completeImage())
  await page.waitForFunction(() => app.draft.files.length === 4)
  const afterDrop = await page.evaluate(() => ({
    files: app.draft.files.map((f) => f.name),
    text: app.draft.text,
  }))
  assert.deepEqual(afterDrop, {
    files: ['image.png', 'a.png', 'b.png', 'c.png'],
    text: '[Image #1]说明[Image #2][Image #3][Image #4]',
  })
  // Only the two Markdown image tokens should read files, even with repeated paths.
  await page.evaluate(() => {
    const text =
      'pic.png、`pic.png`、[原图](pic.png)、![](pic.png)、![对比](<图 片.png>)\n\n' +
      '[报告目录](<D:/Notes/报告 目录/>) 和 [research](research/)'
    app.events = [...app.events, { type: 'assistant', message: { content: text } }]
  })
  const pictures = prose.locator('.inline-image img')
  await pictures.nth(1).waitFor()
  assert.equal(await prose.locator('.file-link[data-file-path="pic.png"]').count(), 2)
  assert.deepEqual(await page.evaluate(() => window.imageReads.sort()), ['pic.png', '图 片.png'])
  assert.deepEqual(await pictures.evaluateAll((imgs) => imgs.map((img) => img.alt)), ['pic.png', '对比'])
  for (const title of ['报告目录', 'research'])
    await prose.getByRole('button', { name: title, exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.openedFolders.slice(-2)), [
    { cwd: 'D:/Notes', path: 'D:/Notes/报告 目录/' },
    { cwd: 'D:/Notes', path: 'research/' },
  ])
  await page.evaluate(() => {
    app.busy = true
  })
  const actionsInBar = page.locator('.bar .send-secondary, .bar .send')
  await actionsInBar.nth(2).waitFor()
  const shapes = await actionsInBar.evaluateAll((buttons) =>
    buttons.map((b) => [b.offsetWidth, b.offsetHeight, getComputedStyle(b).borderRadius]),
  )
  assert.deepEqual(shapes, Array(3).fill([29, 29, '50%']))
  // Leave the next delete target barely inside the right edge. Native Tab
  // scrolling must reveal the whole control, away from the fade.
  await page.evaluate(() => {
    const files = Array.from({ length: 12 }, () => ({ ...app.draft.files[0] }))
    app.draft = { files, text: files.map((_, i) => '[Image #' + (i + 1) + ']').join('') }
  })
  const corners = previews.locator('.corner')
  await corners.nth(11).waitFor()
  const aligned = await corners.evaluateAll((badges) =>
    badges.every((badge) => {
      const rect = badge.getBoundingClientRect()
      const frame = badge.closest('.file').getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      return (
        Math.abs(frame.right - cx - 4) < 1 &&
        Math.abs(cy - frame.top - 4) < 1 &&
        ['.number span', '.remove svg'].every((selector) => {
          const box = badge.querySelector(selector).getBoundingClientRect()
          return (
            Math.abs(cx - box.left - box.width / 2) < 1 && Math.abs(cy - box.top - box.height / 2) < 1
          )
        })
      )
    }),
  )
  assert.ok(aligned, 'The image index and remove glyph must share one inset center')
  const card = previews.locator('.file').nth(7)
  await card.locator('.thumb').focus()
  await card.evaluate(async (node) => {
    await node.querySelector('img').decode()
    const strip = node.parentElement
    const remove = node.querySelector('.remove')
    strip.scrollLeft += remove.getBoundingClientRect().left - strip.getBoundingClientRect().right + 3
  })
  await page.keyboard.press('Tab')
  assert.ok(
    await card
      .locator('.remove')
      .evaluate(
        (node) =>
          document.activeElement === node &&
          node.getBoundingClientRect().right <= node.closest('.strip').getBoundingClientRect().right,
      ),
  )
  assert.deepEqual(errors, [])
  console.log(
    'Selection, mixed attachments, drag cancel, session reference, message and sidebar clicks OK',
  )
} finally {
  await browser?.close()
  await server.close()
}
