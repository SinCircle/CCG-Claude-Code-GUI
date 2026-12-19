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
  expect(fileLanguage('src/lib/example.tsx')).toBe('typescript')
  expect(fileLanguage('docs/file.md')).toBe('markdown')
  expect(fileLanguage('docs/Makefile')).toBe('makefile')
  expect(fileLanguage('docs/test.html')).toBe('xml')
  expect(fileLanguage('old.ps1/notes.txt')).toBeUndefined()
  expect(fileLanguage('old.ps1/README')).toBeUndefined()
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
