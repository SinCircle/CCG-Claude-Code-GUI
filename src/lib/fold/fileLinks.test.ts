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
