// node scripts/document-smoke.mjs [path-to-ccg.exe]
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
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
const docxText = '会话恢复检查完成。'

function smallDocx() {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
        docxText +
        '</w:t></w:r></w:p></w:body></w:document>',
    ),
  })
}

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
  writeFileSync(join(docs, 'session state.js'), source)
  writeFileSync(join(docs, 'restore preview.ps1'), powershell)
  writeFileSync(join(docs, 'review notes.md'), markdown)
  writeFileSync(join(docs, 'review draft.docx'), smallDocx())
  writeFileSync(join(docs, 'review summary.pdf'), smallPdf())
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
  assert.equal(await input.inputValue(), prefix + '@session state.js ' + tail)
  assert.equal(
    await input.evaluate((el) => el.selectionStart),
    prefix.length + '@session state.js '.length,
  )

  // Insert the absolute CLI spelling at the current caret, without touching the OS clipboard.
  const notesPath = join(docs, 'review notes.md')
  await page.keyboard.insertText('@"' + notesPath + '" ')
  const display = prefix + '@session state.js @review notes.md ' + tail
  const paths = ['docs/session state.js', notesPath]
  const attributes = (rows, attr) =>
    rows.evaluateAll((nodes, key) => nodes.map((node) => node.getAttribute(key)), attr)
  assert.equal(await input.inputValue(), display)
  assert.deepEqual(await attributes(mark, 'title'), paths)
  await screenshot('mentions')
  await input.press('Enter')
  const links = page.locator('.thread .prose .file-link')
  await links.nth(5).waitFor({ timeout: 25000 })
  await page.locator('.thread .status').waitFor({ state: 'hidden' })
  assert.equal(await prompt.innerText(), display)
  assert.deepEqual(await attributes(prompt.locator('.file-link'), 'data-file-path'), paths)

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
  const js = link('session state.js')
  assert.equal(await js.getAttribute('data-file-path'), join(docs, 'session state.js'))
  assert.equal(await js.innerText(), 'session state.js')
  await js.click({ button: 'right' })
  const menu = page.locator('.context-menu')
  for (const id of ['copy-path', 'reveal-file']) {
    await menu.locator('[data-action="' + id + '"]:enabled').waitFor()
  }
  await screenshot('document-menu')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await js.click()
  const view = page.locator('#view-document')
  const raw = view.locator('.document-source')
  await raw.waitFor()
  assert.equal(await raw.textContent(), source)
  await page.mouse.move(2, 2)
  await screenshot('document')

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
  await link('review draft.docx').click()
  await view.locator('.docx').filter({ hasText: docxText }).waitFor()
  await link('project icon.png').click()
  const image = view.locator('.body img')
  await image.waitFor()
  await image.evaluate((el) => el.decode())
  assert.ok(await image.evaluate((el) => el.naturalWidth > 0))
  await link('review summary.pdf').click()
  await view.locator('canvas').first().waitFor()
  assert.equal(await page.locator('#tab-document').count(), 1)
  assert.equal(await page.locator('.toast').count(), 0)
})
