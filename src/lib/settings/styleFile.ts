import mist from '../../../docs/styles/mist.ccg.css?raw'
import linen from '../../../docs/styles/linen.ccg.css?raw'
import iris from '../../../docs/styles/iris.ccg.css?raw'

export const template = `/* @ccg-style 1 | My theme | CCG */

:root:not(.dark) {
  --bg: #f9f9f7;
  --accent: #c05b38;
  --accent-text: #a44627;
}

:root.dark {
  --bg: #222220;
  --accent: #ef9773;
}

.timeline .prompt {
  border-radius: 22px;
}
`
export const presets = [
  { id: 'default', zh: '默认', en: 'Default', accent: ['赤陶', 'Clay'], css: '' },
  { id: 'mist', zh: '青雾', en: 'Mist', accent: ['松绿', 'Pine'], css: mist },
  { id: 'linen', zh: '亚麻', en: 'Linen', accent: ['琥珀', 'Amber'], css: linen },
  { id: 'iris', zh: '鸢尾', en: 'Iris', accent: ['鸢紫', 'Violet'], css: iris },
]
export const maxStyleBytes = 64 * 1024
const modes = [':root', ':root:not(.dark)', ':root.dark']
const palette = new Set(
  'bg panel ink muted subtle activity line hover accent accent-text green red'
    .split(' ')
    .map((k) => '--' + k),
)
const parts = [
  '.timeline .prompt',
  '.side-chat .question',
  '.composer .box',
  '.prose',
  '.prose blockquote',
  '.prose code',
  '.snippet',
  '.preview',
  '.timeline .summary',
]
const properties = new Set([
  'color',
  'background-color',
  'border-color',
  'border-radius',
  'box-shadow',
  'font-family',
  'font-weight',
  'letter-spacing',
  'word-spacing',
  'line-height',
  'text-decoration-color',
])
const header = /^\/\* @ccg-style 1 \| ([^|*\r\n]{1,60})(?: \| ([^|*\r\n]{1,60}))? \*\//

// Use native CSS rules. Restrict version 1 to flat, local appearance changes,
// so themes cannot request resources or target settings or permission dialogs.
export function parseStyle(source: string) {
  if (new TextEncoder().encode(source).length > maxStyleBytes) throw Error('size')
  if (source.includes('/* @ccg-persona')) throw Error('rules')
  const css = source.trim()
  const meta = header.exec(css)
  if (!meta?.[1].trim()) throw Error('header')
  const body = css.slice(meta[0].length).replace(/\/\*[\s\S]*?\*\//g, '')
  if (!body.trim() || /[@\\<>!]|(?:url|image-set|attr|env)\s*\(/i.test(body)) throw Error('rules')
  const sheet = new CSSStyleSheet({ media: '(forced-colors: none)' })
  // CSSOM normally recovers from invalid declarations by silently dropping
  // them. Check the authored declarations as well, before accepting a file.
  let cursor = 0
  for (const match of body.matchAll(/([^{}]+)\{([^{}]*)\}/gy)) {
    if (match.index !== cursor || sheet.cssRules.length >= 64) throw Error('rules')
    cursor = match.index + match[0].length
    const selector = match[1].trim()
    const root = modes.includes(selector)
    if (
      !root &&
      !parts.some((part) => selector === part || modes.some((mode) => selector === mode + ' ' + part))
    )
      throw Error('selector')
    const declarations = match[2]
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!declarations.length) throw Error('rules')
    for (const declaration of declarations) {
      const sep = declaration.indexOf(':')
      const name = declaration.slice(0, sep).trim(),
        value = declaration.slice(sep + 1).trim()
      if (root) {
        if (!palette.has(name) || !/^#[a-f0-9]{6}$/i.test(value)) throw Error('color')
      } else if (!properties.has(name) || !CSS.supports(name, value)) throw Error('property')
    }
    try {
      sheet.insertRule(match[0], sheet.cssRules.length)
    } catch {
      throw Error('rules')
    }
  }
  if (body.slice(cursor).trim() || !sheet.cssRules.length) throw Error('rules')
  const rules = Array.from(sheet.cssRules) as CSSStyleRule[]
  for (const dark of [false, true]) {
    const { bg, ink, panel, hover } = paletteValues(rules, dark)
    if ([bg, panel, hover].some((fill) => contrast(fill, ink) < 4.5)) throw Error('contrast')
  }
  return { name: meta[1].trim(), author: meta[2]?.trim(), sheet, rules }
}

function contrast(a: string, b: string) {
  function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const x = parseInt(hex.slice(i, i + 2), 16) / 255
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05
  }
  const ratio = luminance(a) / luminance(b)
  return Math.max(ratio, 1 / ratio)
}

export function paletteFor(source: string, dark: boolean) {
  return paletteValues(source ? parseStyle(source).rules : [], dark)
}
function paletteValues(rules: CSSStyleRule[], dark: boolean) {
  const colors: Record<string, string> = dark
    ? { bg: '#222220', ink: '#eeede8', panel: '#2c2b28', accent: '#ef9773', hover: '#36352f' }
    : { bg: '#f9f9f7', ink: '#2d2d2b', panel: '#fcfcfb', accent: '#c05b38', hover: '#eeeeec' }
  for (const selector of [modes[0], modes[dark ? 2 : 1]]) {
    for (const rule of rules)
      if (rule.selectorText === selector) {
        for (const name of Array.from(rule.style))
          colors[name.slice(2)] = rule.style.getPropertyValue(name).trim().toLowerCase()
      }
  }
  return colors
}

function forMode(rules: CSSStyleRule[], dark: boolean) {
  const selector = modes[dark ? 2 : 1]
  let rule = rules.findLast((r) => r.selectorText === selector)
  if (!rule) {
    const sheet = new CSSStyleSheet()
    sheet.insertRule(selector + ' {}')
    rule = sheet.cssRules[0] as CSSStyleRule
    rules.push(rule)
  }
  return rule.style
}

function serialize(source: string, rules: CSSStyleRule[]) {
  const css = rules
    .filter((r) => r.style.length)
    .map((r) => r.selectorText + ' {\n' + '  ' + r.style.cssText.replaceAll('; ', ';\n  ') + '\n}')
    .join('\n\n')
  if (!css) return ''
  const original = !presets.some((p) => p.css === source) && header.exec(source.trim())?.[0]
  return (original || '/* @ccg-style 1 | My theme */') + '\n\n' + css + '\n'
}

// Presets supply the two mode variants together. Only replace the selected
// token group, including overrides on :root and duplicate mode rules.
export function withPreset(source: string, part: 'bg' | 'accent', preset: string) {
  const rules = source ? parseStyle(source).rules : []
  const next = preset ? parseStyle(preset).rules : []
  const variants = [false, true].map((dark) => ({
    dark,
    before: paletteValues(rules, dark),
    after: paletteValues(next, dark),
  }))
  if (variants.every(({ before, after }) => before[part] === after[part])) return source
  const keys =
    part === 'accent'
      ? ['accent', 'accent-text']
      : ['bg', 'panel', 'hover', 'line', 'muted', 'subtle', 'activity', 'ink']
  for (const rule of rules) {
    if (!modes.includes(rule.selectorText)) continue
    for (const key of keys) rule.style.removeProperty('--' + key)
  }
  for (const { dark, before, after } of variants) {
    const style = forMode(rules, dark)
    if (preset) {
      for (const key of keys) if (after[key]) style.setProperty('--' + key, after[key])
    }
    // Keep manually chosen body text. Otherwise follow the surface palette.
    if (part === 'bg' && !presets.some((p) => paletteFor(p.css, dark).ink === before.ink)) {
      style.setProperty('--ink', before.ink)
    }
  }
  return serialize(source, rules)
}

export function withColor(source: string, dark: boolean, key: string, value: string) {
  const rules = source ? parseStyle(source).rules : []
  const style = forMode(rules, dark)
  style.setProperty('--' + key, value)
  if (key === 'accent') {
    const { bg, ink, panel } = paletteValues(rules, dark)
    let text = value
    for (let n = 0; n < 10 && Math.min(contrast(text, bg), contrast(text, panel)) < 4.5; n++) {
      text =
        '#' +
        [1, 3, 5]
          .map((i) => {
            const from = parseInt(value.slice(i, i + 2), 16)
            const to = parseInt(ink.slice(i, i + 2), 16)
            return Math.round(from + ((to - from) * (n + 1)) / 10)
              .toString(16)
              .padStart(2, '0')
          })
          .join('')
    }
    style.setProperty('--accent-text', text)
  }
  return serialize(source, rules)
}
