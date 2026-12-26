import { expect, it } from 'vitest'
import { createParser } from './markdown'
import { fileReference, inlineImagePath, inlineMediaPath } from './fileLinks'
import { audioTypes, canOpenDocument, mediaKind, videoTypes } from '../documentTypes'

const parser = createParser(true)
const html = (raw: string) => parser.parse(raw, { async: false })
const paths = (raw: string) => [...html(raw).matchAll(/data-file-path="([^"]+)"/g)].map((m) => m[1])

it('does not infer file links from prose, version numbers or inline code', () => {
  const version = '还有 17/18（6.3 刚发布）'
  expect(html(version)).toBe('<p>' + version + '</p>\n')
  const path = 'C:\\Users\\user\\Desktop\\tmp\\example-project-helper.user.js'
  expect(html('文件是 ' + path + '。')).toContain('文件是 ' + path + '。')
  expect(html('文件是 `' + path + '`。')).toContain('<code>' + path + '</code>')
  for (const sample of [
    '项目报告.pdf、source.tex、材料—说明.md 和 “My File.md:5”',
    'src/main.ts:42:3、../docs/My File.md、./README、C:\\输出\\报告（最终版）.pdf',
    '`../docs/My File.md`、`.\\src\\index.ts`、`./README` 和 `讲义.tex:723`',
    '输出到 sample-media/03_export/，另见 `D:\\work\\clips\\`。',
    '**docs/中文.md** 和 (./docs/foo.js)',
    'capture.bin、镜像.iso、演示.PPTX、数据.xlsb、目录.ods、设计.psd、附件.zip',
    '`[文件](notes.md)` 和 \\[文件](notes.md)',
    '[文件][ref]\n\n[ref]: notes.md',
    '![图片][ref]\n\n[ref]: pic.png',
  ])
    expect(paths(sample), sample).toEqual([])
})

it('keeps Windows separators in plain text and in explicit link and image targets', () => {
  const path = 'C:\\work\\.config\\_notes\\(2025) 项目.md'
  expect(html('保存到 ' + path + '，另见 \\_说明\\_。')).toBe(
    '<p>保存到 ' + path + '，另见 _说明_。</p>\n',
  )
  const table = '| 路径 | 操作 |\n| --- | --- |\n| ' + path + ' | [打开](<' + path + '>) |'
  expect(html(table)).toContain('<span class="table-cell">' + path + '</span>')
  expect(paths(table)).toEqual([path])
  expect(paths('[笔记](<' + path + ':12>)')).toEqual([path])
  expect(paths('[笔记](C:\\work\\.config\\_notes\\index.md)')).toEqual([
    'C:\\work\\.config\\_notes\\index.md',
  ])
  expect(paths('![图](<.\\_assets\\#1.png>)')).toEqual(['.\\_assets\\#1.png'])
  expect(paths('[转义](./files/notes\\(1\\).md)')).toEqual(['./files/notes(1).md'])
})

it('keeps the destination of a non-interactive reference definition visible', () => {
  const raw = '[讲义][ref]\n\n[ref]: ./docs/notes.pdf'
  expect(html(raw)).toBe('<p>[讲义][ref]</p>\n<p>[ref]: ./docs/notes.pdf</p>\n')
})

it('waits for a complete inline link before making its destination interactive', () => {
  for (const link of ['[源码](src/file.ts)', '![效果图](pic.png)', '[文件](<D:/资料/讲义.pdf>)']) {
    for (let i = 1; i < link.length; i++) expect(paths(link.slice(0, i)), link.slice(0, i)).toEqual([])
    expect(paths(link)).toHaveLength(1)
  }
})

it('keeps line references out of the file path and respects explicit link labels', () => {
  const path = 'C:\\Users\\example\\My Notes\\中文资料\\课堂讲义与练习（五）.tex'
  const text =
    '见（[讲义](<' +
    path +
    ':723>)）、[](src/main.ts:42:3) 和 [源码](file:///C:/My%20Notes/foo.tex#L12-L18)。'
  expect(paths(text)).toEqual([path, 'src/main.ts', 'C:/My Notes/foo.tex'])
  expect([...html(text).matchAll(/data-file-line="(\d+)"/g)].map((m) => m[1])).toEqual([
    '723',
    '42',
    '12',
  ])
  expect(html(text)).toContain('title="' + path + ':723">讲义</button>）、')
  expect(html(text)).toContain('>main.ts:42:3</button>')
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

it('rejects invalid line positions and remote shares in explicit destinations', () => {
  expect(html('[文件](C:\\notes\\file.tex)')).not.toContain('data-file-line')
  for (const path of [
    'git add file.ts:12',
    'C:\\notes\\file.tex:stream:2',
    'C:\\notes\\file.tex:0',
    './notes/:12',
    '\\\\host\\share\\file.tex:2',
    'https://example.org/src/file.ts#L12',
  ])
    expect(paths('[source](<' + path + '>)'), path).toEqual([])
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
    const link = '[](<' + path.replaceAll('\\', '\\\\') + '>)'
    const label = path.split(/[\\/]/).at(-2)
    expect(paths(link), link).toEqual([path])
    expect(html(link)).toContain('>' + label + '</button>')
  }
  expect(paths('[素材](file:///C:/My%20Clips/) 和 [输出](./exports/)')).toEqual([
    'C:/My Clips/',
    './exports/',
  ])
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
    expect(fileReference(path), path).toBeUndefined()
  expect(paths('git status ./docs/')).toEqual([])
  expect(paths('mkdir docs/')).toEqual([])
  expect(paths('and/or 不会链接 https://example.org/dir/')).toEqual([])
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
    expect(fileReference(path)).toBeUndefined()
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
  expect(paths(text)).toEqual(['docs/My Image.png', 'C:\\图 片\\结果.JPG'])
  expect(paths('已打码：1_masked.png。')).toEqual([])
  expect(paths('结果为 图片.jpeg 和 2_masked.webp')).toEqual([])
  expect(paths('https://example.org/image.png?name=local.jpg')).toEqual([])
  expect(paths('git add image.png')).toEqual([])
  expect(paths(text).every(inlineImagePath)).toBe(true)
  expect(html(text)).not.toContain('<img')
  expect(paths('[![image](file.png)](https://example.org)')).toEqual([])
})

it('requests a preview only for a Markdown image, even when references share a path', () => {
  const raw = 'pic.png、`pic.png`、[打开](pic.png)、![](pic.png)、![效果图](<D:/图 片/1.png>)'
  expect(paths(raw)).toEqual(['pic.png', 'pic.png', 'D:/图 片/1.png'])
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
  expect(html('[](<C:\\A&B\\x&y.js>)')).toContain('title="C:\\A&amp;B\\x&amp;y.js">x&amp;y.js</button>')
  expect(paths('[](<C:\\path\\" onclick="bad.js>)')).toEqual([])
  expect(html('<button data-file-path="bad.md">x</button>')).not.toContain('<button')
})

it('reserves players only for explicit local media embeds, including empty labels', () => {
  for (const [kind, extensions] of [
    ['video', videoTypes],
    ['audio', audioTypes],
  ]) {
    for (const ext of extensions.split(' ')) {
      const path = 'D:/资料/试播 1.' + ext.toUpperCase()
      expect(mediaKind(path)).toBe(kind)
      expect(canOpenDocument(path)).toBe(true)
      const link = '[](<' + path + '>)'
      expect(html(link)).not.toContain('data-media-alt')
      expect(html('!' + link)).toContain('data-media-alt=""')
      expect(paths('!' + link)).toEqual([path])
    }
  }
  expect(html('![试听 "A"](sample%20A.mp3)')).toContain('data-media-alt="试听 &quot;A&quot;"')
  expect(html('![sample](sound.wav)')).not.toMatch(/<(audio|video|source)\b/)
  for (const path of [
    'https://host/a.mp4',
    '//host/a.mp4',
    'data:audio/wav;base64,AA',
    '../a.wav',
    'x/../b.mp4',
    '%2e%2e/private.mp3',
    'clip.mp4.exe',
    'clip.m3u8',
    'movie.mp4/',
  ]) {
    expect(inlineMediaPath(path), path).toBe(false)
    expect(html('![](' + path + ')'), path).not.toContain('data-media-alt')
  }
  for (const text of [
    '[![](clip.mp4)](https://example.org)',
    '`![](sound.wav)`',
    '![](clip.mp4',
    '\\![](clip.mp4)',
  ])
    expect(html(text)).not.toContain('data-media-alt')
})
