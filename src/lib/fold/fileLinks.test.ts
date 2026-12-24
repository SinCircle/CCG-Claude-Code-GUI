import { expect, it } from 'vitest'
import { createParser } from './markdown'
import { inlineImagePath, localFile, proseFiles } from './fileLinks'

const parser = createParser(true)
const html = (raw: string) => parser.parse(raw, { async: false })
const paths = (raw: string) => [...html(raw).matchAll(/data-file-path="([^"]+)"/g)].map((m) => m[1])

it('abbreviates standalone inline paths and preserves the original path in the button', () => {
  const path = String.raw`C:\Users\user\Desktop\tmp\example-project-helper.user.js`
  const expected =
    '<button type="button" class="file-link" data-file-path="' +
    path +
    '" title="' +
    path +
    '">example-project-helper.user.js</button>'
  expect(html('文件是 `' + path + '`。')).toContain('文件是 ' + expected + '。')
  expect(html('文件是 ' + path + '。')).toContain('文件是 ' + expected + '。')
  expect(paths('`../docs/My File.md` 和 `.\\src\\index.ts`、`./README`')).toEqual([
    '../docs/My File.md',
    '.\\src\\index.ts',
    './README',
  ])
  expect(paths('`src/lib/文件.test.ts` 与 `C:\\输出\\报告（最终版）.pdf`')).toEqual([
    'src/lib/文件.test.ts',
    'C:\\输出\\报告（最终版）.pdf',
  ])
})

it('keeps line references out of the file path and respects explicit link labels', () => {
  const name = '示范课程-课堂讲义与练习（五）.tex'
  const path = 'C:\\Users\\example\\My Notes\\中文资料\\' + name
  for (const sample of ['`' + path + ':723`', path + ':723']) {
    const text = '见（' + sample + '）。'
    expect(paths(text), text).toEqual([path])
    expect(html(text)).toContain('data-file-line="723"')
    expect(html(text)).toContain('title="' + path + ':723">' + name + ':723</button>）。')
  }
  const text = 'src/main.ts:42:3， “My File.md:5” 和 [源码](file:///C:/My%20Notes/foo.tex#L12-L18)。'
  expect(paths(text)).toEqual(['src/main.ts', 'My File.md', 'C:/My Notes/foo.tex'])
  expect([...html(text).matchAll(/data-file-line="(\d+)"/g)].map((m) => m[1])).toEqual(['42', '5', '12'])
  expect(html(text)).toContain('>main.ts:42:3</button>，')
  expect(html(text)).toContain('title="C:/My Notes/foo.tex#L12-L18">源码</button>。')
  expect(paths('[构建](./Dockerfile#L3)')).toEqual(['./Dockerfile'])
})

it('links short labels to separate files even when the full paths contain spaces and parentheses', () => {
  const base = 'D:/课程 资料/域论自学手册（五） (修订)'
  const pair = `[手册](<${base}.pdf>) / [源码](<${base}.tex:723>)`
  const table = `| 资料 |\n| --- |\n| ${pair} |`
  expect(paths(table)).toEqual([base + '.pdf', base + '.tex'])
  expect(html(table)).toContain(`title="${base}.pdf">手册</button> / `)
  expect(html(table)).toContain(`data-file-line="723" title="${base}.tex:723">源码</button>`)
  expect(html('[**A & B**](D:/资料/讲义.pdf)')).toContain('><strong>A &amp; B</strong></button>')
  expect(html('[](D:/资料/讲义.tex:23)')).toContain('>讲义.tex:23</button>')
  expect(paths('[别名.pdf](<D:/资料/讲义.pdf>)')).toEqual(['D:/资料/讲义.pdf'])
  expect(paths('[终稿](<D:/课程%20资料/进度 100%.pdf>)')).toEqual(['D:/课程 资料/进度 100%.pdf'])
})

it('keeps only the outer link interactive when a label itself contains links', () => {
  const nested = '[阅读 [附录](inner.pdf) 和 notes.md](outer.pdf)'
  expect(paths(nested)).toEqual(['outer.pdf'])
  expect(html(nested)).toContain('>阅读 附录 和 notes.md</button>')
  expect(html('[<https://example.org>](outer.pdf)')).not.toContain('<a ')
})

it('does not treat drive letters, commands, remote paths or arbitrary streams as line positions', () => {
  expect(html('`C:\\notes\\file.tex`')).not.toContain('data-file-line')
  for (const source of [
    '`git add file.ts:12`',
    '`C:\\notes\\file.tex:stream:2`',
    '`C:\\notes\\file.tex:0`',
    '`./notes/:12`',
    '`\\\\host\\share\\file.tex:2`',
    '[source](https://example.org/src/file.ts#L12)',
  ])
    expect(paths(source), source).toEqual([])
})

it('keeps full directory targets while displaying only the last folder name', () => {
  const folders = [
    'sample-media\\18_preview_cut\\',
    '项目/导出 结果/',
    './docs/资料/',
    '..\\files\\',
    'D:/studio/My Files/',
    'D:\\输出\\第一版（最终）\\',
  ]
  for (const path of folders) {
    const code = '`' + path + '`'
    const label = path.split(/[\\/]/).at(-2)
    expect(paths(code), code).toEqual([path])
    expect(html(code)).toContain('title="' + path + '">' + label + '</button>')
  }
  expect(paths('[素材](file:///C:/My%20Clips/) 和 [输出](./exports/)')).toEqual([
    'C:/My Clips/',
    './exports/',
  ])
  expect(paths('输出到 sample-media/03_export/，另见 D:\\work\\clips\\。')).toEqual([
    'sample-media/03_export/',
    'D:\\work\\clips\\',
  ])
})

it('keeps spaces and punctuation in bracketed inline media titles', () => {
  const file = '[ABC] 示例片段：第一集 （高清版） [ID123] .mp4'
  expect(paths('片段 `' + file + '`。')).toEqual([file])
  expect(paths('`' + file + '.exe`')).toEqual([])
})

it('does not turn commands, shares, URLs or ordinary slash expressions into folders', () => {
  for (const path of [
    'cd ./src/',
    'mkdir docs/',
    'rm -rf docs/',
    'x = src/',
    'a / b /',
    'a/b',
    'https://example.org/dir/',
    'example.org/dir/',
    '\\\\server\\share\\',
    '\\\\?\\C:\\dir\\',
    '//host/path/',
    'folder/CON/',
    'C:\\data:stream\\',
  ])
    expect(paths('`' + path + '`'), path).toEqual([])
  expect(paths('git status ./docs/')).toEqual([])
  expect(paths('mkdir docs/')).toEqual([])
  expect(paths('and/or 不会链接 https://example.org/dir/')).toEqual([])
})

it('links project filenames in code spans without including adjacent explanatory text', () => {
  const pdf = '项目报告-示例数据-2025-01-01.pdf'
  const note = '（1 页 A4，正文约占 70%）'
  const text = '已生成 `' + pdf + '`' + note + '，源文件 `source.tex` 和 `材料-示例数据说明.md`。'
  expect(paths(text)).toEqual([pdf, 'source.tex', '材料-示例数据说明.md'])
  expect(html(text)).toContain('>' + pdf + '</button>' + note)
  expect(paths('`Pre-lab Report.pdf`（A4）')).toEqual(['Pre-lab Report.pdf'])
  expect(paths('`Optics — Report (v2).PDF`，`仪器 1（修订版）.docx`，`Résumé–2026.xlsx`。')).toEqual([
    'Optics — Report (v2).PDF',
    '仪器 1（修订版）.docx',
    'Résumé–2026.xlsx',
  ])
  expect(paths('见 `report.pdf`、[源文件](source.tex) 和 [材料](材料-示例数据说明.md)。')).toEqual([
    'report.pdf',
    'source.tex',
    '材料-示例数据说明.md',
  ])
})

it('recognizes common binary file names for Explorer without enabling execution', () => {
  expect(paths('输出 capture.bin、镜像.iso 和 core.dll。')).toEqual([
    'capture.bin',
    '镜像.iso',
    'core.dll',
  ])
})

it('recognizes documents handled by an external application even without a folder', () => {
  expect(paths('演示.PPTX、汇报.ppsx、数据.xlsb、目录.ods、设计.psd、附件.zip。')).toEqual([
    '演示.PPTX',
    '汇报.ppsx',
    '数据.xlsb',
    '目录.ods',
    '设计.psd',
    '附件.zip',
  ])
})

it('keeps Chinese and English punctuation outside bare names and paths in prose', () => {
  const text = '输出：项目报告-示例数据-2025-01-01.pdf（1 页），source.tex；材料—示例数据说明.md。'
  expect(paths(text)).toEqual(['项目报告-示例数据-2025-01-01.pdf', 'source.tex', '材料—示例数据说明.md'])
  expect(paths('“My File.pdf” 和 《预习 报告.docx》、report.PDF (A4).')).toEqual([
    'My File.pdf',
    '预习 报告.docx',
    'report.PDF',
  ])
  expect(paths('C:\\work\\report.pdf（1 页），docs/source.tex【源码】。')).toEqual([
    'C:\\work\\report.pdf',
    'docs/source.tex',
  ])
})

it('does not reinterpret expressions, commands, web links or identifiers as project files', () => {
  for (const example of [
    '`3.14`、`v1.2.3`、`user.name`、`Node.js`、`www.example.org`',
    'response.json()、`const x = report.pdf`、`*.pdf`',
    '`xelatex source.tex` 和 `git add report.pdf`',
    '`Get-Content notes.md` 和 `Start-Process report.pdf`',
    'pdflatex report.tex',
    'https://example.org/test.pdf?name=report.md',
    '[`report.pdf`](https://example.org/report.pdf)',
    'person@example.pdf、`person@example.md`',
    '`file.pdf.exe`、report.pdf.exe',
  ])
    expect(paths(example), example).toEqual([])
})

it('preserves punctuation and prose between multiple paths including Chinese and spaces', () => {
  const pathsInText = [
    String.raw`D:\我的 文档\2025 报告 (v2).pdf`,
    'src/lib/workflows.test.ts',
    '../src/文件.md',
  ]
  const text = '已写入' + pathsInText[0] + '，请查阅 ' + pathsInText[1] + ' 和 ' + pathsInText[2] + '。'
  expect(proseFiles(text).map((m) => m.path)).toEqual(pathsInText)
  expect(paths(text)).toEqual(pathsInText)
  expect(html(text)).toContain('</button>，请查阅 <button')
  expect(paths('Read **docs/中文.md**. See (./docs/foo.js).')).toEqual(['docs/中文.md', './docs/foo.js'])
  const hidden = 'C:\\work\\.config\\_notes\\(2025) 项目.md'
  expect(paths('保存到 ' + hidden + '。')).toEqual([hidden])
  expect(paths('C:\\work\\report.pdf.')).toEqual(['C:\\work\\report.pdf'])
  expect(paths('./README')).toEqual(['./README'])
  expect(paths('and/or click src/foo.ts')).toEqual(['src/foo.ts'])
})

it('resolves local Markdown links and keeps web links and email labels intact', () => {
  expect(paths('[点此](<C:\\旧 文件\\报告.pdf>)、[文件](file:///C:/My%20Files/demo.md)')).toEqual([
    'C:\\旧 文件\\报告.pdf',
    'C:/My Files/demo.md',
  ])
  expect(paths('[说明](README.md) 和 [源码](src/foo.ts#L12)')).toEqual(['README.md', 'src/foo.ts'])
  expect(
    paths(
      '[`src/app.ts`](https://example.org/project/a.ts) https://example.com/path/file.js name@example.org',
    ),
  ).toEqual([])
  for (const path of [
    '//host/path/file.md',
    'file://host/path/file.md',
    'https://example.com/file.md',
    'mailto:a@example.org',
    'javascript:alert(1)',
    'javascript%3Aalert.html',
  ])
    expect(localFile(path, true)).toBeUndefined()
})

it('leaves shell, ordinary code, math, snippets and their copy button untouched', () => {
  const raw = '```js\nconst p = "src/test.js"\n```\n\n$src/a.ts$ and `git diff ./foo.js` and `a/b`'
  expect(paths(raw)).toEqual([])
  expect(html(raw)).toContain('<button type="button">复制</button>')
  expect(html(raw)).toContain('<span class="tex-inline">src/a.ts</span>')
  for (const sample of [
    'cd C:\\work\\file.txt',
    'node src/app.js',
    'C:\\tools\\test.exe --help',
    'example.org/src/app.ts',
    'me@example.com/src/test.ts',
    '`C:\\bin\\tool.exe --help`',
    '`src/file.ts && rm other.ts`',
    '`https://example.com/a.ts`',
  ])
    expect(paths(sample), sample).toEqual([])
})

it('keeps local image references as file buttons, never parser-created img elements', () => {
  const text =
    '![预览](docs/My%20Image.png) 和 ![对比](<C:\\图 片\\结果.JPG>)、`output.webp`、./图.png。'
  expect(paths(text)).toEqual(['docs/My Image.png', 'C:\\图 片\\结果.JPG', 'output.webp', './图.png'])
  expect(paths('已打码：1_masked.png。')).toEqual(['1_masked.png'])
  expect(paths('结果为 图片.jpeg 和 2_masked.webp')).toEqual(['图片.jpeg', '2_masked.webp'])
  expect(paths('https://example.org/image.png?name=local.jpg')).toEqual([])
  expect(paths('git add image.png')).toEqual([])
  expect(paths(text).every(inlineImagePath)).toBe(true)
  expect(html(text)).not.toContain('<img')
  expect(paths('[![image](file.png)](https://example.org)')).toEqual([])
})

it('requests a preview only for a Markdown image, even when references share a path', () => {
  const raw = 'pic.png、`pic.png`、[打开](pic.png)、![](pic.png)、![效果图](<D:/图 片/1.png>)'
  expect(paths(raw)).toEqual(['pic.png', 'pic.png', 'pic.png', 'pic.png', 'D:/图 片/1.png'])
  expect([...html(raw).matchAll(/data-image-alt="([^"]*)"/g)].map((m) => m[1])).toEqual(['', '效果图'])
  for (const literal of ['\\![说明](pic.png)', '![]\\(pic.png)', '`![](pic.png)`', '![说明](pic.png'])
    expect(html(literal), literal).not.toContain('data-image-alt')
  expect(html('![图 "A"](pic.png)')).toContain('data-image-alt="图 &quot;A&quot;"')
})

it('never auto-loads remote, parent, device or active-content image references', () => {
  for (const path of [
    'https://example.org/image.png',
    '//host/share/p.png',
    '\\\\host\\share\\p.png',
    'file://host/share/p.png',
    'data:image/png;base64,abc',
    'folder/../secret.png',
    '%2e%2e/secret.png',
    '../private.jpg',
    '/outside.png',
    'file.svg',
  ]) {
    expect(inlineImagePath(path), path).toBe(false)
    expect(paths('![保留说明](' + path + ')').some(inlineImagePath), path).toBe(false)
  }
  expect(html('![保留说明](https://example.org/p.png)')).toContain('保留说明')
})

it('escapes names, rejects injected attributes and does not interpret user HTML', () => {
  expect(html('`C:\\A&B\\x&y.js`')).toContain('title="C:\\A&amp;B\\x&amp;y.js">x&amp;y.js</button>')
  expect(paths('`C:\\path\\" onclick="bad.js`')).toEqual([])
  expect(html('<button data-file-path="bad.md">x</button>')).not.toContain('<button')
})
