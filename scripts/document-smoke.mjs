// node scripts/document-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktopSmoke } from './desktop-smoke.mjs'

const source = [
  '// Preserve the reading position when a session reopens.',
  'export function restoreSession(session) {',
  "  const draft = session.draft ?? ''",
  '  const scrollTop = Math.max(0, session.scrollTop ?? 0)',
  '  return { draft, scrollTop }',
  '}',
].join('\n')
const powershell = [
  '<#',
  '  展示会话恢复摘要。',
  '  保留原文中的空行和标记。',
  '#>',
  '',
  '$project = "demo-project"',
  `$label = '<em data-preview="example">恢复检查</em>'`,
  '$summary = "' + 'Draft restored. Reading position preserved. '.repeat(10) + '"',
  '',
  'Write-Output "$project $label $summary"',
].join('\r\n')
const markdown = '# 恢复检查\n\n- 草稿保留\n- 阅读位置不变'

function smallPdf() {
  // ASCII only, so object positions and stream lengths are byte offsets.
  const content = '0.2 0.2 0.2 rg 30 200 110 10 re f\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 260] /Resources << >> /Contents 4 0 R >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream',
  ]
  let pdf = '%PDF-1.4\n'
  let xref = 'xref\n0 5\n0000000000 65535 f \n'
  for (const [index, object] of objects.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
  }
  return pdf + xref + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
}

await desktopSmoke(async ({ page, screenshot, cwd }) => {
  assert.match(cwd, /^[a-z]:\\.*\\ccg-test-[^\\]+\\demo-project$/i)
  const docs = join(cwd, 'docs')
  mkdirSync(docs)
  const folder = '测试 资料'
  const folderPath = join(docs, folder)
  const relativeFolder = 'docs/' + folder + '/'
  mkdirSync(join(folderPath, 'inside'), { recursive: true })
  writeFileSync(join(docs, 'session state.js'), source)
  writeFileSync(join(docs, 'restore preview.ps1'), powershell)
  writeFileSync(join(docs, 'review notes.md'), markdown)
  writeFileSync(join(docs, 'review summary.pdf'), smallPdf())
  const binary = join(docs, 'capture.bin')
  const customText = '这是自定义格式的纯文本。\nPreserve this line.'
  writeFileSync(binary, Buffer.from([0x43, 0x43, 0x47, 0, 0x01, 0x02]))
  writeFileSync(join(docs, 'custom.ccgnote'), customText)
  const slides = '汇报 slides.pptx'
  const external = [
    slides,
    'old deck.ppt',
    'review draft.docx',
    'results.xlsx',
    'clip.mp4',
    'archive.zip',
    'page.html',
    'table.csv',
  ]
  for (const name of external) writeFileSync(join(docs, name), '')
  copyFileSync('src-tauri/icons/icon.png', join(docs, 'project icon.png'))

  const input = page.locator('.composer textarea')
  const prompt = page.locator('.thread article.user .prompt')
  const mark = page.locator('.composer .mirror mark')
  const selectedHint = page.locator('.floating .hint.selected:enabled')
  await input.waitFor()
  await page.locator('.bar .model .effort').waitFor({ timeout: 20000 })

  await input.fill('/autocompact')
  await selectedHint.filter({ hasText: '/autocompact' }).waitFor()
  await input.press('Tab')
  const usage = page.locator('.composer .usage')
  await usage
    .locator('.syntax')
    .filter({ hasText: /\/autocompact\s+\S/ })
    .waitFor()
  assert.equal(await input.inputValue(), '/autocompact ')
  const examples = usage.locator('.examples button')
  assert.deepEqual(await examples.allTextContents(), ['auto', '500k'])
  await screenshot('command-usage')
  await examples.filter({ hasText: '500k' }).click()
  assert.equal(await input.inputValue(), '/autocompact 500k')
  assert.equal(await prompt.count(), 0)

  const prefix = 'CCG_DOCUMENT_TEST 请先阅读 '
  const tail = '再检查摘要。'
  await input.fill(prefix + tail)
  await input.evaluate((el, offset) => el.setSelectionRange(offset, offset), prefix.length)
  await page.keyboard.insertText('@sessi')
  await selectedHint.filter({ hasText: 'docs/session state.js' }).waitFor()
  await input.press('Tab')
  await mark.waitFor()
  assert.equal(await mark.getAttribute('title'), 'docs/session state.js')
  const slot = '\u2007\u2007'
  const firstReference = prefix + slot + 'session state.js '
  assert.equal(await input.inputValue(), firstReference + tail)
  assert.equal(await input.evaluate((el) => el.selectionStart), firstReference.length)

  // Insert the absolute CLI spelling at the current caret, without touching the OS clipboard.
  const notesPath = join(docs, 'review notes.md')
  await page.keyboard.insertText('@"' + notesPath + '" @"' + relativeFolder + '" ')
  const display = firstReference + slot + 'review notes.md ' + slot + folder + ' ' + tail
  const paths = ['docs/session state.js', notesPath, relativeFolder]
  const attributes = (rows, attr) =>
    rows.evaluateAll((nodes, key) => nodes.map((node) => node.getAttribute(key)), attr)
  assert.equal(await input.inputValue(), display)
  assert.deepEqual(await attributes(mark, 'title'), paths)
  const decoration = (locator) =>
    locator.first().evaluate((el) => {
      const style = getComputedStyle(el.querySelector('.reference-label'))
      return [style.borderBottomStyle, style.borderBottomWidth, style.borderBottomColor]
    })
  const inputDecoration = await decoration(mark)
  // WebView2 snaps a 1 CSS px border to device pixels at fractional display scales.
  const borderWidth = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:absolute;visibility:hidden;border-bottom:1px solid'
    document.body.append(probe)
    const width = getComputedStyle(probe).borderBottomWidth
    probe.remove()
    return width
  })
  assert.deepEqual(inputDecoration.slice(0, 2), ['solid', borderWidth])
  await screenshot('mentions')
  await input.press('Enter')
  const links = page.locator('.thread .prose .file-link')
  const fileCount = readdirSync(docs).length
  await links.nth(fileCount - 1).waitFor({ timeout: 25000 })
  await page.locator('.thread .status').waitFor({ state: 'hidden' })
  assert.equal(await links.count(), fileCount)
  const plain = page.locator('.thread .prose p').filter({ hasText: '17/18' })
  assert.equal(await plain.innerText(), '17/18（6.3 刚发布）、capture.bin、review notes.md。')
  assert.equal(await plain.locator('a,button,svg,img').count(), 0)
  assert.equal(await prompt.innerText(), display.replaceAll(slot, ''))
  assert.deepEqual(await attributes(prompt.locator('.file-link'), 'data-file-path'), paths)

  assert.deepEqual(await decoration(prompt.locator('.file-link')), inputDecoration)
  assert.deepEqual(await decoration(links), inputDecoration)
  await prompt.hover()
  await page.locator('.thread article.user button.edit-message').click()
  const cancel = page.locator('.composer button.cancel-edit')
  await cancel.waitFor()
  assert.equal(await input.inputValue(), display)
  assert.deepEqual(await attributes(mark, 'title'), paths)
  await cancel.click()
  await prompt.waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await prompt.count(), 1)
  assert.deepEqual(await attributes(prompt.locator('.file-link'), 'data-file-path'), paths)

  const link = (name) => links.filter({ hasText: name })
  const preview = page.locator('.thread .prose .inline-image[data-zoomable]')
  await link('project icon.png').scrollIntoViewIfNeeded()
  await preview.waitFor()
  assert.equal(await preview.getAttribute('data-file-path'), join(docs, 'project icon.png'))
  assert.equal(await link('project icon.png').count(), 1)
  assert.equal(
    await preview
      .locator('img')
      .evaluate((img) => img.src.startsWith('data:image/png;base64,') && img.naturalWidth > 0),
    true,
  )
  await screenshot('inline-image')
  await preview.click()
  const enlarged = page.locator('dialog.image-viewer[open] img')
  await enlarged.waitFor()
  assert.ok((await enlarged.boundingBox()).width > (await preview.locator('img').boundingBox()).width)
  await screenshot('inline-image-zoom')
  await page.keyboard.press('Escape')
  await enlarged.waitFor({ state: 'hidden' })

  // The mock reply lists the fixture directory. Remove the external targets
  // before clicking so even an IPC fallback cannot open a desktop application.
  for (const name of external) unlinkSync(join(docs, name))
  const menu = page.locator('.context-menu')
  const openDefault = menu.locator('[data-action="open-default"]')
  const view = page.locator('[id^="view-document-"]:not([hidden])')
  const intercepted = await page.evaluateHandle(() => {
    const original = window.fetch
    const calls = []
    const reveals = []
    const copies = []
    const drags = []
    const folders = []
    const endpoints = new Map([
      [window.__TAURI_INTERNALS__.convertFileSrc('open_document', 'ipc'), calls],
      [window.__TAURI_INTERNALS__.convertFileSrc('open_directory', 'ipc'), folders],
      [window.__TAURI_INTERNALS__.convertFileSrc('reveal_document', 'ipc'), reveals],
      [window.__TAURI_INTERNALS__.convertFileSrc('copy_file', 'ipc'), copies],
      [window.__TAURI_INTERNALS__.convertFileSrc('drag_file', 'ipc'), drags],
    ])
    window.fetch = async (url, init) => {
      const log = endpoints.get(String(url))
      if (!log) return original(url, init)
      log.push(JSON.parse(init.body))
      return new Response('null', {
        headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'ok' },
      })
    }
    return { calls, reveals, copies, drags, folders, restore: () => (window.fetch = original) }
  })
  try {
    const calls = () => intercepted.evaluate((stub) => stub.calls)
    // A missing video is handled by the media reader, never the operating system.
    const expected = external
      .filter((name) => name !== 'clip.mp4')
      .map((name) => ({ cwd, path: join(docs, name) }))
    for (const name of external) {
      await link(name).click()
      await link(name).click({ button: 'right' })
      await openDefault.waitFor()
      const actions = await attributes(menu.locator('[data-action]'), 'data-action')
      assert.equal(actions[0], 'open-default', name)
      assert.ok(!actions.includes('preview-file'), name)
      assert.ok(actions.includes('reveal-file') && actions.includes('copy-file'), name)
      assert.ok(actions.includes('copy-filename') && !actions.includes('copy-path'), name)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
    }
    assert.deepEqual(await calls(), expected)
    assert.equal(await page.locator('[id^="tab-document-"]').count(), 0)

    // Intercept the native requests to keep the user's clipboard and desktop untouched.
    await link(slides).click({ button: 'right' })
    await menu.locator('[data-action="copy-file"]').click()
    await menu.waitFor({ state: 'hidden' })
    await page.waitForFunction((stub) => stub.copies.length === 1, intercepted)
    assert.deepEqual(await intercepted.evaluate((stub) => stub.copies), [
      { cwd, path: join(docs, slides) },
    ])

    const expectedDrags = []
    const drags = () => intercepted.evaluate((stub) => stub.drags)
    const selection = () => page.evaluate(() => String(window.getSelection()))
    async function dragItem(from, path, clickCount = 1) {
      await from.scrollIntoViewIfNeeded()
      const box = await from.boundingBox()
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down({ clickCount })
      await page.mouse.move(x + 2, y)
      assert.deepEqual(await drags(), expectedDrags)
      // Movement inside CCG stays local. Only crossing the window edge
      // hands off to the shell, even when the original text was selected.
      await page.mouse.move(x + 24, y, { steps: 9 })
      assert.equal(await selection(), '')
      await page.mouse.move(x - 26, y, { steps: 8 })
      assert.equal(await selection(), '')
      assert.deepEqual(await drags(), expectedDrags)
      await page.mouse.move(0, y)
      expectedDrags.push({ cwd, path })
      await page.waitForFunction(
        ([stub, count]) => stub.drags.length === count,
        [intercepted, expectedDrags.length],
      )
      await page.mouse.up({ clickCount })
      assert.deepEqual(await drags(), expectedDrags)
      assert.equal(await selection(), '')
    }
    const file = link('session state.js')
    const filePath = join(docs, 'session state.js')
    const editor = page.locator('.composer textarea')
    async function dragToEditor(from, path, cancel = false) {
      await from.scrollIntoViewIfNeeded()
      const initial = await editor.inputValue()
      await from.hover()
      await page.mouse.down()
      await editor.hover({ force: true })
      const target = page.locator('.composer[data-file-drop]')
      await target.waitFor()
      if (cancel) await page.keyboard.press('Escape')
      await page.mouse.up()
      await target.waitFor({ state: 'detached' })
      assert.deepEqual(await drags(), expectedDrags)
      assert.equal(await selection(), '')
      if (cancel) assert.equal(await editor.inputValue(), initial)
      else {
        const marks = page.locator('.composer mark.file-link')
        await marks.waitFor()
        assert.equal(await marks.getAttribute('title'), path)
        await editor.fill('')
        await marks.waitFor({ state: 'detached' })
      }
    }
    await dragToEditor(file, filePath, true)
    await dragToEditor(file, filePath)
    await dragItem(file, filePath)
    await file.evaluate((el) => {
      const text = el.querySelector('.reference-label').lastChild
      window.getSelection().setBaseAndExtent(text, 3, text, 10)
    })
    assert.equal(await selection(), 'sion st')
    await dragItem(file, filePath)
    await dragItem(file, filePath, 2)
    await dragItem(file.locator('.reference-icon'), filePath)

    // A user mention has a trailing slash. The reply gets the folder icon
    // asynchronously from the on-disk directory probe, without changing its path.
    const mention = prompt.locator('.file-link').filter({ hasText: folder })
    await dragItem(mention, relativeFolder)
    const directory = link(folder)
    await directory.scrollIntoViewIfNeeded()
    await directory.locator('.lucide-folder').waitFor()
    assert.equal(await directory.getAttribute('data-directory'), 'true')
    await directory.click({ button: 'right' })
    await menu.locator('[data-action="copy-file"]').click()
    await page.waitForFunction((stub) => stub.copies.length === 2, intercepted)
    assert.deepEqual(await intercepted.evaluate((stub) => stub.copies.at(-1)), { cwd, path: folderPath })
    await dragToEditor(directory, folderPath)
    await dragItem(directory, folderPath)
    await dragItem(directory.locator('.reference-icon'), folderPath)
    const folders = () => intercepted.evaluate((stub) => stub.folders)
    assert.deepEqual(await folders(), [])
    await directory.click()
    await page.waitForFunction((stub) => stub.folders.length > 0, intercepted)
    assert.deepEqual(await folders(), [{ cwd, path: folderPath }])
    assert.deepEqual(await drags(), expectedDrags)
    assert.equal(await page.locator('[id^="tab-document-"]').count(), 0)

    await link(slides).click({ button: 'right' })
    await openDefault.waitFor()
    await screenshot('document-open-default')
    await openDefault.click()
    await menu.waitFor({ state: 'hidden' })
    expected.push({ cwd, path: join(docs, slides) })
    assert.deepEqual(await calls(), expected)
    assert.equal(await page.locator('[id^="tab-document-"]').count(), 0)

    // Unknown extensions must reach the native reader. Only the binary
    // should be handed off to Explorer, without first opening a preview tab.
    const reveals = () => intercepted.evaluate((stub) => stub.reveals)
    assert.deepEqual(await reveals(), [])
    const bin = link('capture.bin')
    assert.equal(await bin.getAttribute('data-file-path'), binary)
    await bin.click()
    await page.waitForFunction((stub) => stub.reveals.length > 0, intercepted)
    assert.deepEqual(await reveals(), [{ cwd, path: binary }])
    assert.equal(await page.locator('[id^="tab-document-"]').count(), 0)
    await link('custom.ccgnote').click()
    assert.equal(await view.locator('.document-source').textContent(), customText)
    await dragToEditor(view.locator('.document-path'), join(docs, 'custom.ccgnote'))
    await dragItem(view.locator('.document-path'), join(docs, 'custom.ccgnote'))

    await link('project icon.png').click()
    const image = page.locator('dialog.image-viewer[open] img')
    await image.waitFor()
    await image.evaluate((el) => el.decode())
    assert.ok(await image.evaluate((el) => el.naturalWidth > 0))
    await page.keyboard.press('Escape')
    await image.waitFor({ state: 'detached' })
    assert.equal(await view.locator('.document-source').textContent(), customText)
    await link('review summary.pdf').click()
    await view.locator('canvas').first().waitFor()
    assert.deepEqual(await calls(), expected, 'Internal previews launched a default application')
    assert.deepEqual(await reveals(), [{ cwd, path: binary }])
  } finally {
    await intercepted.evaluate((stub) => stub.restore())
    await intercepted.dispose()
  }
  for (const target of [link('review summary.pdf'), preview]) {
    await target.click({ button: 'right' })
    await openDefault.waitFor()
    assert.ok(await openDefault.isEnabled())
    for (const id of ['preview-file', 'reveal-file', 'copy-file']) {
      await menu.locator('[data-action="' + id + '"]:enabled').waitFor()
    }
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  }
  const js = link('session state.js')
  assert.equal(await js.getAttribute('data-file-path'), join(docs, 'session state.js'))
  assert.equal(await js.innerText(), 'session state.js')
  await js.click({ button: 'right' })
  for (const id of ['preview-file', 'copy-file', 'reveal-file']) {
    await menu.locator('[data-action="' + id + '"]:enabled').waitFor()
  }
  assert.equal(await openDefault.count(), 0)
  await screenshot('document-menu')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await js.click()
  const raw = view.locator('.document-source')
  await raw.waitFor()
  assert.equal(await raw.textContent(), source)
  await page.mouse.move(2, 2)
  await screenshot('document')
  const expand = view.locator('.tools > .expand-panel:last-child')
  assert.equal(await page.locator('.expand-panel').count(), 1)
  const tools = await view.locator('.tools .icon').evaluateAll((buttons) =>
    buttons.map((el) => {
      const { x, y, height } = el.getBoundingClientRect()
      return { x, center: y + height / 2 }
    }),
  )
  assert.ok(
    tools.every((b, i) => Math.abs(b.center - tools[0].center) <= 0.5 && (!i || b.x > tools[i - 1].x)),
  )
  await expand.click()
  await page.locator('aside.expanded [id^="view-document-"]:not([hidden])').waitFor()
  await expand.click()
  await page.locator('aside.expanded').waitFor({ state: 'hidden' })
  assert.equal(await raw.textContent(), source)

  const ps = link('restore preview.ps1')
  assert.equal(await ps.getAttribute('data-file-path'), join(docs, 'restore preview.ps1'))
  await ps.click()
  const body = view.locator('.body.code')
  const code = body.locator('.document-source.syntax')
  await code.locator('.hljs-variable').filter({ hasText: '$project' }).first().waitFor()
  assert.equal(await code.textContent(), powershell)
  assert.equal(await code.locator('em, [data-preview]').count(), 0)
  const colors = await code.evaluate((el) =>
    ['comment', 'variable', 'string'].map(
      (kind) => getComputedStyle(el.querySelector('.hljs-' + kind)).color,
    ),
  )
  assert.ok(new Set(colors).size >= 2)
  const wrap = view.locator('.wrap-toggle[aria-pressed]')
  const numbers = code.locator('.line-number')
  const first = code.locator('.line-number[data-line="1"]')
  const lines = powershell.split('\n').map((_, index) => String(index + 1))
  const overflowing = () => body.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  assert.equal(await wrap.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await attributes(numbers, 'data-line'), lines)
  assert.ok(await overflowing())
  await page.mouse.move(2, 2)
  await screenshot('code-preview')
  const x = (await first.boundingBox()).x
  const endY = (await numbers.last().boundingBox()).y
  await body.evaluate((el) => (el.scrollLeft = 200))
  assert.ok(await body.evaluate((el) => el.scrollLeft > 0))
  assert.ok(Math.abs((await first.boundingBox()).x - x) < 1)
  await wrap.click()
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true')
  assert.equal(await overflowing(), false)
  assert.ok((await numbers.last().boundingBox()).y > endY)
  assert.deepEqual(await attributes(numbers, 'data-line'), lines)
  assert.equal(await code.textContent(), powershell)
  await wrap.click()
  assert.equal(await wrap.getAttribute('aria-pressed'), 'false')
  assert.ok(await overflowing())

  await link('review notes.md').click()
  await view.locator('h1').filter({ hasText: '恢复检查' }).waitFor()
  await view.locator('.tools button:not(.icon)').click()
  assert.equal(await raw.textContent(), markdown)
  assert.equal(await page.locator('[id^="tab-document-"]').count(), 5)
  assert.equal(await page.locator('.toast').count(), 0)
})
