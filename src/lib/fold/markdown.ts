import { Marked, Renderer, type Token, type TokenizerAndRendererExtension } from 'marked'
import markedCjkFriendly from 'marked-cjk-friendly'
import DOMPurify from 'dompurify'
import { mount, unmount } from 'svelte'
import { highlightCode } from '../syntax'
import { invoke } from '@tauri-apps/api/core'
import { openWebLink } from '../webLink'
import { basename } from '../claude'
import ReferenceIcon from '../ReferenceIcon.svelte'
import { fileGlyph } from '../FileIcon.svelte'
import { extension, isDirectoryPath } from '../documentTypes'
import type { Lang } from './feed'
import {
  fileReference,
  inlineImagePath,
  projectImage,
  proseFiles,
  type FileReference,
} from './fileLinks'
import { proseMotion } from './proseMotion'
import { repairFences } from './fences'

function escape(s: string) {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// Tokenize before Markdown consumes backslashes and underscores inside TeX.
function math(level: 'block' | 'inline'): TokenizerAndRendererExtension {
  const name = 'tex-' + level
  return {
    name,
    level,
    start(src) {
      const offset = src.search(level === 'block' ? /\n(?:\$\$|\\\[)/ : /(?:\$|\\[([])/)
      return offset < 0 ? undefined : offset + (level === 'block' ? 1 : 0)
    },
    tokenizer(src) {
      const block = src.startsWith('$$') || src.startsWith('\\[')
      if (!block && (level === 'block' || (!src.startsWith('\\(') && !/^\$(?!\s)/.test(src)))) return
      const n = block || src[0] === '\\' ? 2 : 1
      const end = src[0] === '$' ? '$'.repeat(n) : block ? '\\]' : '\\)'
      let pos = src.indexOf(end, n)
      while (pos > 0 && src[pos - 1] === '\\' && src[pos - 2] !== '\\') pos = src.indexOf(end, pos + 1)
      if (pos <= n) return
      const value = src.slice(n, pos)
      if (n === 1 && (/[\r\n]|\s$/.test(value) || /\d/.test(src[pos + n] || ''))) return
      if (level === 'block' && !/^\s*(?:\n|$)/.test(src.slice(pos + n))) return
      return { type: name, raw: src.slice(0, pos + n), text: value, block }
    },
    renderer(token) {
      return (
        '<span class="' +
        (token.block ? 'tex-block' : 'tex-inline') +
        '">' +
        escape(token.text) +
        '</span>'
      )
    },
  }
}

function fileButton(
  { path, line, suffix = '' }: FileReference,
  { labelHtml, imageAlt }: { labelHtml?: string; imageAlt?: string } = {},
) {
  const attr = escape(path)
  const at = line ? ` data-file-line="${line}"` : ''
  // An empty alt still requests a preview. Ordinary file references omit the attribute.
  const image = imageAlt === undefined ? '' : ` data-image-alt="${escape(imageAlt)}"`
  const label = labelHtml?.trim() || escape(basename(path) + suffix)
  return `<button type="button" class="file-link" data-file-path="${attr}"${at}${image} title="${attr}${escape(suffix)}">${label}</button>`
}

// Markdown splits "\.config" and "\_notes" into escapes. Rejoin just the
// tokens covered by a drive path; escapes elsewhere retain Markdown semantics.
function preserveSeparators(tokens: Token[]) {
  for (let i = 1; i < tokens.length; i++) {
    const prev = tokens[i - 1]
    if (
      tokens[i].type !== 'escape' ||
      prev.type !== 'text' ||
      prev.escaped ||
      prev.tokens ||
      !/[a-z]:/i.test(prev.text)
    )
      continue
    const start = prev.text.length
    let raw = prev.text
    for (let j = i; j < tokens.length && raw.length - start < 2048; j++) {
      if (tokens[j].type !== 'escape' && tokens[j].type !== 'text') break
      raw += tokens[j].raw
    }
    const match = proseFiles(raw).find(({ index, end }) => index < start && end > start)
    if (!match) continue
    while (tokens[i] && prev.text.length < match.end) prev.text += tokens.splice(i, 1)[0].raw
  }
}

// Parser output is untrusted until sanitized in formatMessage.
export function createParser(zh: boolean) {
  let insideLink = false
  const plain = new Renderer()
  return new Marked(markedCjkFriendly(), {
    gfm: true,
    // GFM can consume adjacent Chinese prose or the next Markdown link
    // as part of a bare URL. Leave both forms of autolink in the text.
    tokenizer: { url: () => undefined, autolink: () => undefined },
    hooks: { preprocess: repairFences },
    extensions: [math('inline'), math('block')],
    walkTokens(token) {
      if ('tokens' in token && token.tokens && token.raw.includes('\\')) preserveSeparators(token.tokens)
    },
    renderer: {
      tablecell({ header, align, tokens }) {
        const tag = header ? 'th' : 'td'
        const alignment = align ? ` align="${align}"` : ''
        const content = this.parser.parseInline(tokens)
        return `<${tag}${alignment}><span class="table-cell">${content}</span></${tag}>\n`
      },
      html({ text }) {
        return escape(text)
      },
      image({ href, text }) {
        const ref = !insideLink && fileReference(href, true)
        return ref && inlineImagePath(ref.path)
          ? fileButton(ref, { imageAlt: text })
          : escape(text || (zh ? '图片' : 'Image'))
      },
      codespan({ text }) {
        const ref = !insideLink && fileReference(text)
        return ref ? fileButton(ref) : false
      },
      text(token) {
        if (insideLink || token.type !== 'text' || token.tokens || token.escaped) return false
        const files = proseFiles(token.text)
        if (!files.length) return false
        const render = (text: string) => plain.text({ ...token, text })
        let html = ''
        let cursor = 0
        for (const ref of files) {
          html += render(token.text.slice(cursor, ref.index)) + fileButton(ref)
          cursor = ref.end
        }
        return html + render(token.text.slice(cursor))
      },
      link({ tokens, href, raw }) {
        if (insideLink) return this.parser.parseInline(tokens)
        insideLink = true
        try {
          const text = this.parser.parseInline(tokens)
          const ref = fileReference(href, true)
          if (ref) return fileButton(ref, { labelHtml: text })
          // Marked also sends [label][reference] here. Only [label](url) is clickable.
          if (!raw.endsWith(')') || !/^https?:\/\//i.test(href) || !text.trim()) return text
          return '<a href="' + escape(href) + '" rel="noreferrer noopener">' + text + '</a>'
        } finally {
          insideLink = false
        }
      },
      code({ lang, text }) {
        const label = escape(lang?.split(/\s+/)[0] || '')
        const lines = (text.match(/\n/g)?.length ?? 0) + 1
        const numbers = Array.from({ length: lines }, (_, i) => i + 1).join('\n')
        return (
          '<div class="snippet"><div class="snippet-title"><span>' +
          label +
          '</span>' +
          '<button type="button">' +
          (zh ? '复制' : 'Copy') +
          '</button></div>' +
          '<pre><span class="code-lines" aria-hidden="true">' +
          numbers +
          '</span><code class="syntax">' +
          escape(text) +
          '</code></pre></div>'
        )
      },
    },
  })
}
const parsers = { zh: createParser(true), en: createParser(false) }

// Keep SVG out of the untrusted Markdown grammar. Capture the editor's
// static markup once per glyph, never per path or streaming chunk.
const icons = new Map<ReturnType<typeof fileGlyph>, Node>()
function referenceIcon(path: string) {
  const glyph = fileGlyph(path)
  let icon = icons.get(glyph)
  if (!icon) {
    const target = document.createElement('span')
    const instance = mount(ReferenceIcon, { target, props: { path } })
    icon = target.firstElementChild!.cloneNode(true)
    void unmount(instance)
    icons.set(glyph, icon)
  }
  return icon.cloneNode(true)
}

function decorateLinks(clean: DocumentFragment) {
  for (const link of clean.querySelectorAll<HTMLElement>('button.file-link[data-file-path],a[href]')) {
    const path = link.dataset.filePath ?? link.getAttribute('href')!
    link.classList.add('file-link')
    const label = document.createElement('span')
    label.className = 'reference-label'
    label.append(referenceIcon(path), ...link.childNodes)
    link.append(label)
  }
}

function formatMessage(text: string, lang: Lang): DocumentFragment {
  try {
    const html = parsers[lang].parse(text, { async: false })
    const clean = DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: [
        'p',
        'em',
        'strong',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'a',
        'blockquote',
        'ul',
        'ol',
        'li',
        'pre',
        'code',
        'br',
        'del',
        'hr',
        'table',
        'thead',
        'tbody',
        'tr',
        'th',
        'td',
        'div',
        'span',
        'button',
        'input',
      ],
      ALLOWED_ATTR: [
        'type',
        'disabled',
        'checked',
        'class',
        'href',
        'rel',
        'start',
        'align',
        'title',
        'data-file-path',
        'data-file-line',
        'data-image-alt',
      ],
      // Drive letters can resemble URI schemes in inert paths and alt text.
      ADD_URI_SAFE_ATTR: ['data-file-path', 'data-image-alt'],
      ALLOW_DATA_ATTR: false,
    })
    if (clean) {
      decorateLinks(clean)
      return clean
    }
  } catch {
    /* Fall back to text on malformed or excessively nested Markdown. */
  }
  const fragment = document.createDocumentFragment()
  const pre = document.createElement('pre')
  pre.textContent = text
  fragment.append(pre)
  return fragment
}

// A later token can change earlier Markdown (tables and reference links).
// Parse the full message, but reconcile only the differences in its sanitized
// DOM. In particular, a new paragraph must not tear down KaTeX or reset a
// code block's scroll position, syntax highlighting or copy feedback.
function sameElement(a: HTMLElement, b: HTMLElement) {
  if (a.tagName !== b.tagName || a.attributes.length !== b.attributes.length) return false
  for (const attr of b.attributes) if (a.getAttribute(attr.name) !== attr.value) return false
  return true
}

function updateText(node: Text, text: string) {
  const old = node.data
  if (old === text) return
  if (text.startsWith(old)) node.appendData(text.slice(old.length))
  else {
    let start = 0
    while (start < old.length && old[start] === text[start]) start++
    node.replaceData(start, old.length - start, text.slice(start))
  }
}

type Message = { lang: Lang; text: string; streaming?: boolean; cwd?: string }

// Only inspect visible links in settled replies. Ambiguous paths need just
// metadata. Inline images still require a bounded project-local read.
function observeLinks(node: HTMLElement, { cwd, lang, streaming }: Message) {
  if (streaming || !cwd) return
  const slots = new Map<Element, ChildNode | null>()
  for (const link of node.querySelectorAll<HTMLElement>('button.file-link[data-file-path]')) {
    const path = link.dataset.filePath
    if (!path || isDirectoryPath(path) || /^[\\/]/.test(path)) continue
    if (!extension(path)) {
      slots.set(link, null)
      continue
    }
    if (link.dataset.imageAlt === undefined) continue
    // A zero-size slot keeps asynchronously decoded images in document order,
    // after their paragraph (including any punctuation after the filename).
    const slot = document.createComment('')
    const block = link.closest('p,li,td,th,h1,h2,h3,h4,h5,h6')
    if (block && node.contains(block)) block.append(slot)
    else link.after(slot)
    slots.set(link, slot)
  }
  if (!slots.size) return
  async function checkFolders(links: HTMLElement[]) {
    const paths = [...new Set(links.map((link) => link.dataset.filePath!))]
    const folders = new Set(await invoke<string[]>('document_directories', { cwd, paths }))
    for (const link of links) {
      const path = link.dataset.filePath!
      if (!slots.has(link) || !node.contains(link) || !folders.has(path)) continue
      // Keep the selection, label and original clipboard path intact.
      link.dataset.directory = 'true'
      link.querySelector('.reference-prefix')?.replaceChildren(...referenceIcon(path + '/').childNodes)
    }
  }
  async function load(link: HTMLElement, slot: ChildNode) {
    const path = link.dataset.filePath!
    const src = await projectImage(cwd, path)
    if (!node.contains(slot) || !src) return
    const img = new Image()
    img.alt = link.dataset.imageAlt || link.textContent || ''
    img.src = src
    await img.decode()
    if (!node.contains(slot)) return
    const preview = document.createElement('button')
    preview.type = 'button'
    preview.className = 'inline-image'
    preview.dataset.zoomable = ''
    preview.dataset.filePath = path
    preview.setAttribute('aria-label', (lang === 'zh' ? '放大图片 ' : 'Enlarge image ') + img.alt)
    preview.append(img)
    slot.replaceWith(preview)
    slots.set(link, preview)
  }
  const observer = new IntersectionObserver((entries) => {
    const ambiguous: HTMLElement[] = []
    for (const { target, isIntersecting } of entries) {
      const slot = slots.get(target)
      if (!isIntersecting || slot === undefined || !node.contains(target)) continue
      observer.unobserve(target)
      if (slot) void load(target as HTMLElement, slot).catch(() => slot.remove())
      else ambiguous.push(target as HTMLElement)
    }
    for (let i = 0; i < ambiguous.length; i += 128)
      void checkFolders(ambiguous.slice(i, i + 128)).catch(() => {})
  })
  for (const link of slots.keys()) observer.observe(link)
  return () => {
    observer.disconnect()
    slots.forEach((slot) => slot?.remove())
    slots.clear()
  }
}

export function enhance(node: HTMLElement, options: Message) {
  const timers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>()
  const rendered = new WeakMap<HTMLElement, { source: string; language?: string }>()
  let disposed = false

  function patch(parent: HTMLElement, clean: HTMLElement | DocumentFragment, depth = 0) {
    if (!parent.firstChild || depth > 96) {
      if (clean.nodeType === Node.DOCUMENT_FRAGMENT_NODE) parent.replaceChildren(clean)
      else {
        parent.replaceChildren()
        while (clean.firstChild) parent.appendChild(clean.firstChild)
      }
      return
    }
    const next = Array.from(clean.childNodes)
    for (const [index, child] of next.entries()) {
      const old = parent.childNodes[index]
      if (!old) parent.appendChild(child)
      else if (old instanceof Text && child instanceof Text) updateText(old, child.data)
      else if (old instanceof HTMLElement && child instanceof HTMLElement && sameElement(old, child)) {
        if (old instanceof HTMLButtonElement && timers.has(old)) continue
        const enriched = rendered.get(old)
        if (enriched) {
          const text = child.textContent || ''
          if (enriched.language === undefined) {
            if (text === enriched.source) continue
          } else {
            // A code stream may pause long enough to highlight an incomplete
            // block. Keep its colored prefix until the next highlight pass.
            const previous = old.textContent || ''
            const lang = old.closest('.snippet')?.querySelector('span')?.textContent
            if (lang === enriched.language && text.startsWith(previous) && text.length <= 45000) {
              if (text.length > previous.length) {
                const suffix = text.slice(previous.length)
                if (old.lastChild instanceof Text) old.lastChild.appendData(suffix)
                else old.append(suffix)
              }
              continue
            }
          }
          rendered.delete(old)
        }
        if (!old.isEqualNode(child)) patch(old, child, depth + 1)
      } else old.replaceWith(child)
    }
    while (parent.childNodes.length > next.length) parent.lastChild!.remove()
  }
  async function activate(e: MouseEvent) {
    if (!(e.target instanceof Element)) return
    const link = e.target.closest('a')
    if (link) {
      try {
        await openWebLink(e, link)
      } catch {
        link.title = options.lang === 'zh' ? '无法打开链接' : 'Unable to open link'
      }
      return
    }
    const btn = e.target.closest('button')
    const code = btn?.closest('.snippet')?.querySelector('code')
    if (!btn || !code || e.type !== 'click') return
    const zh = options.lang === 'zh'
    try {
      await navigator.clipboard.writeText(code.textContent || '')
      btn.textContent = zh ? '已复制' : 'Copied'
    } catch {
      btn.textContent = zh ? '复制失败' : 'Copy failed'
    }
    if (disposed || !node.contains(btn)) return
    clearTimeout(timers.get(btn))
    timers.set(
      btn,
      setTimeout(() => {
        btn.textContent = options.lang === 'zh' ? '复制' : 'Copy'
        timers.delete(btn)
      }, 1500),
    )
  }
  async function typeset(formulas: HTMLElement[]) {
    const [{ default: katex }] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    if (disposed) return
    for (const formula of formulas) {
      if (!node.contains(formula) || rendered.has(formula)) continue
      const source = formula.textContent || ''
      if (source.length > 8000) continue
      try {
        katex.render(source, formula, {
          displayMode: formula.classList.contains('tex-block'),
          trust: false,
          maxExpand: 500,
          maxSize: 20,
          strict: 'ignore',
        })
      } catch {
        formula.textContent = source
      }
      rendered.set(formula, { source })
    }
  }
  function pendingCode(block: HTMLElement) {
    const language = block.querySelector('span')?.textContent
    const code = block.querySelector('code')
    if (!language || !code) return
    const source = code.textContent || ''
    const cached = rendered.get(code)
    if (source.length > 45000 || (cached?.source === source && cached.language === language)) return
    return { code, source, language }
  }
  async function highlight() {
    for (const snippet of node.querySelectorAll<HTMLElement>('.snippet')) {
      const pending = pendingCode(snippet)
      if (!pending) continue
      const { code, source, language } = pending
      const clean = await highlightCode(source, language)
      if (disposed) return
      if (
        !node.contains(code) ||
        snippet.querySelector('span')?.textContent !== language ||
        code.textContent !== source
      )
        continue
      if (clean) patch(code, clean)
      rendered.set(code, { source, language })
    }
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  let motion: ReturnType<typeof proseMotion> | undefined
  function render(append = false) {
    const clean = formatMessage(options.text, options.lang)
    const reveal = append ? (motion ??= proseMotion(node)).prepare(clean) : undefined
    patch(node, clean)
    reveal?.()
    const formulas = Array.from(node.querySelectorAll<HTMLElement>('.tex-block,.tex-inline')).filter(
      (formula) => !rendered.has(formula),
    )
    if (formulas.length) void typeset(formulas).catch(() => {})
    // Throttle changed code only. Continuous prose after a closing fence
    // should not indefinitely postpone highlighting the completed block.
    if (
      timeout === undefined &&
      Array.from(node.querySelectorAll<HTMLElement>('.snippet')).some(pendingCode)
    ) {
      timeout = setTimeout(() => {
        timeout = undefined
        void highlight().catch(() => {})
      }, 120)
    }
  }
  node.addEventListener('click', activate)
  node.addEventListener('auxclick', activate)
  render(options.streaming)
  let clearLinks = observeLinks(node, options)
  return {
    update(next: typeof options) {
      const prior = options
      options = next
      const unchanged = prior.text === next.text && prior.lang === next.lang && prior.cwd === next.cwd
      if (unchanged && prior.streaming === next.streaming) return
      clearLinks?.()
      if (unchanged) {
        if (!next.streaming) motion?.finish()
        clearLinks = observeLinks(node, options)
        return
      }
      const append =
        (prior.streaming || next.streaming) &&
        prior.lang === next.lang &&
        next.text.startsWith(prior.text)
      if (!append) {
        motion?.destroy()
        motion = undefined
      }
      render(append)
      clearLinks = observeLinks(node, options)
      if (!next.streaming) motion?.finish()
    },
    destroy() {
      disposed = true
      clearLinks?.()
      motion?.destroy()
      node.removeEventListener('click', activate)
      node.removeEventListener('auxclick', activate)
      clearTimeout(timeout)
      timers.forEach((timer) => clearTimeout(timer))
    },
  }
}
