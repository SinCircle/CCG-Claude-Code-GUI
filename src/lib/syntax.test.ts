import { beforeEach, expect, it, vi } from 'vitest'
import { fileLanguage, highlightCode } from './syntax'
import { lineCount } from './numberedSource'

// Exercise the actual lazy grammars. In the node suite assert the exact
// sanitizer contract; the WebView suite covers the resulting browser DOM.
const sanitize = vi.hoisted(() => vi.fn())
vi.mock('dompurify', () => ({ default: { sanitize } }))
beforeEach(() => {
  sanitize.mockReset()
})

it('selects a grammar only for known filenames, including PowerShell modules and manifests', () => {
  for (const suffix of ['PS1', 'psm1', 'psd1']) {
    expect(fileLanguage('C:\\项目\\tools.build.' + suffix)).toBe('powershell')
  }
  for (const suffix of ['TEX', 'latex', 'ltx', 'sty', 'cls', 'dtx', 'tikz']) {
    expect(fileLanguage('C:\\课程笔记\\自学手册（五）.' + suffix)).toBe('latex')
  }
  expect(fileLanguage('D:/work/build.cmd')).toBe('dos')
  expect(fileLanguage('src/lib/example.tsx')).toBe('typescript')
  expect(fileLanguage('docs/file.md')).toBe('markdown')
  expect(fileLanguage('docs/Makefile')).toBe('makefile')
  expect(fileLanguage('docs/test.html')).toBe('xml')
  expect(fileLanguage('old.ps1/notes.txt')).toBeUndefined()
  expect(fileLanguage('old.ps1/README')).toBeUndefined()
})

it('highlights TeX macros, math and comments in long notes without interpreting their markup', async () => {
  const line = '\\section{笔记} $\\alpha^2+\\beta^2$ % <img> 示例\r\n'
  const source = line.repeat(Math.ceil(165_000 / line.length))
  const fragment = { textContent: source }
  sanitize.mockReturnValue(fragment)
  expect(await highlightCode(source, 'tex')).toBe(fragment)
  const [html] = sanitize.mock.calls[0]
  expect(html).toContain('<span class="hljs-keyword">\\section</span>')
  expect(html).toContain('<span class="hljs-keyword">\\alpha</span>')
  expect(html).toContain('<span class="hljs-comment">% &lt;img&gt; 示例</span>&#13;\n')
  expect(await highlightCode(source.repeat(2), 'latex')).toBeUndefined()
  expect(sanitize).toHaveBeenCalledOnce()
})

it('shares the batch grammar for Windows command files', async () => {
  const source = '@echo %USERNAME%'
  const fragment = { textContent: source }
  sanitize.mockReturnValue(fragment)
  expect(await highlightCode(source, 'bat')).toBe(fragment)
  expect(sanitize.mock.calls[0][0]).toContain('<span class="hljs-variable">%USERNAME%</span>')
})

it('treats CRLF as one logical break and preserves blank and terminal lines', () => {
  expect(lineCount('一\r\n\r\n三\n四\r五\n')).toBe(6)
  expect(lineCount('one')).toBe(1)
  expect(lineCount('x\n'.repeat(25000))).toBe(25001)
})

it('escapes embedded markup before sanitizing and preserves the Windows line endings', async () => {
  const source = '$x = "<img src=x onerror=alert(1)>"\r\nWrite-Host $x\r\n'
  const fragment = { textContent: source }
  sanitize.mockReturnValue(fragment)
  expect(await highlightCode(source, 'ps1')).toBe(fragment)
  const [html, options] = sanitize.mock.calls[0]
  expect(html).toContain('hljs-variable')
  expect(html).toContain('&lt;img')
  expect(html).not.toContain('<img')
  expect(html).toContain('&#13;\n')
  expect(options).toEqual({
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['span'],
    ALLOWED_ATTR: ['class'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  })
})

it('retains plain text for unknown languages, large sources or altered output', async () => {
  expect(await highlightCode('source', 'no-such-grammar')).toBeUndefined()
  expect(await highlightCode('X'.repeat(8200), 'ts')).toBeUndefined()
  expect(await highlightCode('a\n'.repeat(81000), 'js')).toBeUndefined()
  expect(sanitize).not.toHaveBeenCalled()
  sanitize.mockReturnValue({ textContent: 'incorrect' })
  expect(await highlightCode('const ok = 1', 'js')).toBeUndefined()
  expect(sanitize).toHaveBeenCalledOnce()
})
