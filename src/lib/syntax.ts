import DOMPurify from 'dompurify'

// Only opt in known file types. Unlabelled prose and .txt files stay plain.
const languages = new Map<string, string>()
for (const group of [
  'powershell ps1 psm1 psd1 pwsh ps',
  'javascript js jsx cjs mjs',
  'typescript ts tsx cts mts',
  'json jsonc jsonl ipynb',
  'xml html htm xhtml svg vue svelte csproj xaml',
  'css',
  'scss',
  'less',
  'markdown md mdx mdown',
  'python py pyw pyi',
  'ruby rb',
  'perl pl pm',
  'php',
  'lua',
  'r',
  'c h',
  'cpp cxx cc hpp hxx hh',
  'csharp cs',
  'objectivec m mm',
  'go',
  'rust rs',
  'java',
  'kotlin kt kts',
  'swift',
  'vbnet vb',
  'bash sh zsh bashrc zshrc',
  'makefile mk',
  'diff patch',
  'ini toml cfg properties editorconfig',
  'yaml yml',
  'sql',
  'graphql gql',
]) {
  const names = group.split(' ')
  for (const name of names) languages.set(name, names[0])
}

export function fileLanguage(path: string) {
  const filename = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const dot = filename.lastIndexOf('.')
  if (dot < 0) return filename === 'makefile' ? 'makefile' : undefined
  return languages.get(filename.slice(dot + 1))
}

// Leave large files, minified bundles and excessively token-dense output as
// selectable plain text. Never infer a language from untrusted file contents.
export async function highlightCode(
  source: string,
  language: string,
): Promise<DocumentFragment | undefined> {
  if (!source || source.length > 160000 || !language) return
  if (source.length > 8192 && source.split(/[\r\n]/).some((line) => line.length > 8192)) return
  const label = language.trim().toLowerCase()
  const name = languages.get(label) ?? label
  try {
    const hljs = (await import('highlight.js/lib/common')).default
    if (name === 'powershell' && !hljs.getLanguage(name)) {
      const ps = (await import('highlight.js/lib/languages/powershell')).default
      if (!hljs.getLanguage(name)) hljs.registerLanguage(name, ps)
    }
    if (!hljs.getLanguage(name)) return
    const html = hljs.highlight(source, { language: name, ignoreIllegals: true }).value
    if (html.length > 1000000) return
    // HTML parsing normalizes literal CR/LF. Preserve the exact source,
    // including Windows line endings, through sanitization and copying.
    const clean = DOMPurify.sanitize(html.replaceAll('\r', '&#13;'), {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: ['span'],
      ALLOWED_ATTR: ['class'],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    })
    if (clean?.textContent === source) return clean
  } catch {
    // Rendering must remain usable if a grammar or a lazy chunk fails.
  }
}
