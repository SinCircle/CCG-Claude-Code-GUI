import { preparePreview, renderImage } from './renderImage'

// SVG images cannot use the page's web fonts. Embed the loaded KaTeX faces
// from the app bundle, without resolving any URLs from the message.
async function mathFonts() {
  await document.fonts.ready
  const fonts: Promise<string>[] = []
  for (const sheet of document.styleSheets) {
    if (sheet.href && new URL(sheet.href).origin !== location.origin) continue
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSFontFaceRule)) continue
      const { fontFamily, fontStyle, fontWeight } = rule.style
      if (!/^["']?KaTeX_/.test(fontFamily)) continue
      if (!document.fonts.check(fontStyle + ' ' + fontWeight + ' 14px ' + fontFamily)) continue
      const src = rule.style.getPropertyValue('src').match(/url\(["']?([^"')]+)["']?\)/)?.[1]
      if (!src) continue
      const url = new URL(src, sheet.href ?? document.baseURI)
      if (url.protocol === 'data:') fonts.push(Promise.resolve(rule.cssText))
      else if (url.origin === location.origin && url.pathname.endsWith('.woff2'))
        fonts.push(embedFont(rule, url))
    }
  }
  return (await Promise.all(fonts)).join('')
}

async function embedFont(rule: CSSFontFaceRule, url: URL) {
  const res = await fetch(url)
  if (!res.ok) throw new Error('Font unavailable')
  const bytes = new Uint8Array(await res.arrayBuffer())
  const data = btoa(String.fromCharCode(...bytes))
  return rule.cssText.replace(
    rule.style.getPropertyValue('src'),
    'url(data:font/woff2;base64,' + data + ')',
  )
}

// Copy just the rendered Markdown. Measure a detached copy so opening a long
// table, wrapping code or clearing a chart hover never moves the live reply.
export async function replyImage(prose: HTMLElement) {
  const source = prose.cloneNode(true) as HTMLElement
  const css = getComputedStyle(prose)
  const padding = 18
  const width = Math.ceil(prose.getBoundingClientRect().width) + 2 * padding
  source.style.width = width + 'px'
  source.style.padding = padding + 'px'
  source.style.backgroundColor = css.getPropertyValue('--bg')
  source.style.color = css.color
  source.style.font = css.font
  source.style.containerType = 'inline-size'
  for (const control of source.querySelectorAll(
    '.snippet-title button, .media-card, .katex-mathml, .preview-block:has(.preview:not(.source)) > .snippet',
  ))
    control.remove()
  for (const link of source.querySelectorAll('[href]')) link.removeAttribute('href')
  for (const preview of source.querySelectorAll<HTMLElement>('.preview')) preparePreview(preview)
  const fonts = source.querySelector('.katex') ? await mathFonts() : ''
  return renderImage(
    source,
    () => {
      let extra = 0
      for (const box of source.querySelectorAll('table, .chart-scroll, .data, .tex-block'))
        extra = Math.max(extra, box.scrollWidth - box.clientWidth)
      if (extra) source.style.width = width + extra + 'px'
      for (const code of source.querySelectorAll<HTMLElement>('pre code')) {
        if (code.scrollWidth <= code.clientWidth) continue
        code.style.whiteSpace = 'pre-wrap'
        code.style.overflowWrap = 'anywhere'
        code.style.paddingInlineStart = 'var(--snippet-inset)'
        // A fixed column of line numbers would no longer align after wrapping.
        code.parentElement?.querySelector('.code-lines')?.remove()
      }
    },
    fonts,
  )
}
