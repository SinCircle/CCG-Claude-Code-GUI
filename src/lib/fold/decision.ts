const lineWidth = 130
const words = new Intl.Segmenter(undefined, { granularity: 'word' })
const chars = new Intl.Segmenter()
const formatting = /<\/?(?:b|strong|i|em|u|s|del)\s*>/gi

// Balance short questions across lines. Keep punctuation with its word and
// leave explicit formatting intact (the renderer parses tags line by line).
function wrap(line: string, measure: (text: string) => number) {
  const width = measure(line)
  if (width <= lineWidth || line.match(formatting)) return [line]
  const target = width / Math.ceil(width / lineWidth)
  const parts = Array.from(words.segment(line), ({ segment }) => segment).flatMap((word) =>
    measure(word) <= lineWidth ? [word] : Array.from(chars.segment(word), ({ segment }) => segment),
  )
  const lines: string[] = []
  let current = ''
  for (const part of parts) {
    if (
      current.trim() &&
      !/^[\s,.:;!?，。：；！？、）】)]/.test(part) &&
      measure(current + part) - measure(part) / 2 > target
    ) {
      lines.push(current.trimEnd())
      current = ''
    }
    current += part
  }
  if (current) lines.push(current)
  return lines
}

function textMetrics() {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d')!
  ctx.font =
    '500 13px "Segoe UI Variable Text", "Segoe UI", "Noto Sans SC", "Microsoft YaHei UI", sans-serif'
  return (s: string) => ctx.measureText(s.replace(formatting, '')).width
}

let measure: ReturnType<typeof textMetrics>

// Called on a parsed diagram node, never the original Markdown source.
export function measureDecision(node: { label: string }) {
  measure ??= textMetrics()
  const lines = node.label.split('\n').flatMap((line) => wrap(line, measure))
  node.label = lines.join('\n')
  // Fit the padded text box between the slopes. Aim for a 2:1 diamond,
  // letting longer questions grow sideways before adding another line.
  const textWidth = Math.max(...lines.map(measure)) + 11
  const textHeight = lines.length * 17 + 6
  const ideal = Math.round(textHeight + textWidth / 2)
  const height = Math.min(2 * textHeight + 12, Math.max(2 * textHeight + 2, ideal))
  const width = Math.max(1.8 * height, textWidth / (1 - textHeight / height))
  return { width: Math.ceil(width), height }
}
