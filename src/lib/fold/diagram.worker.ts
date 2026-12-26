import { renderMermaidSVG } from 'beautiful-mermaid'
import { measureDecision } from './decision'
import { mindmap } from './mindmap'

// ELK tests for a missing document to decide whether it owns a worker.
// Here it must use its in-process dispatcher and leave our message port alone.
// beautiful-mermaid also saves and restores self during ELK setup.
Object.defineProperties(globalThis, {
  document: { value: null },
  self: { value: globalThis, writable: true, configurable: true },
})

// Edge routing reserves the library's default 40px on the right and bottom
// even when a smaller graph padding is requested. Start with matching margins
// and reduce all four together. Sequence diagrams use a fixed 30px instead.
function diagramBounds(svg: string, source: string) {
  const inset = (/^sequenceDiagram/i.test(source) ? 30 : 40) - 8
  return svg.replace(
    /viewBox="0 0 ([\d.]+) ([\d.]+)" width="[\d.]+" height="[\d.]+"/,
    (original, w, h) => {
      const width = Number(w) - inset * 2
      const height = Number(h) - inset * 2
      if (width <= 0 || height <= 0) return original
      return `viewBox="${inset} ${inset} ${width} ${height}" width="${width}" height="${height}"`
    },
  )
}

function draw(source: string) {
  if (/^mindmap\s*\n/i.test(source)) return mindmap(source)
  // Keep layout local. The renderer normally adds web font imports.
  const options = {
    bg: 'var(--ccg-panel)',
    fg: 'var(--ccg-ink)',
    accent: 'var(--ccg-accent)',
    muted: 'var(--ccg-muted)',
    surface: 'var(--ccg-hover)',
    border: 'var(--ccg-line)',
    padding: 40,
    nodeSpacing: 12,
    layerSpacing: 26,
    measureDecision,
  }
  const svg = renderMermaidSVG(source, options)
    .replace(/^\s*@import[^\n]+/gm, '')
    // Trim the renderer's 8px label padding to 2px without moving text or connectors.
    .replace(
      '<style>',
      `<style>
      .node[data-shape="rectangle"] rect { rx: 7px; ry: 7px }
      .edge-label rect, rect[fill="var(--bg)"][stroke="var(--_inner-stroke)"] { stroke: none }
      .edge-label rect { clip-path: inset(6px) fill-box }
    `,
    )
    .replace(/text \{ font-family:[^}]*\}/, 'text { font-family: var(--ccg-sans); }')
    .replace(/\.mono \{ font-family:[^}]*\}/, '.mono { font-family: var(--ccg-mono); }')
  if (
    !svg.includes('<text') ||
    /<(?:script|foreignObject|image|a)\b|@import|(?:href|on\w+)\s*=|url\((?!#)/i.test(svg)
  )
    return ''
  return diagramBounds(svg, source)
}

self.onmessage = ({ data }: MessageEvent<string>) => {
  try {
    const svg = draw(data.trim())
    self.postMessage(svg && svg.length <= 512000 ? svg : '')
  } catch {
    self.postMessage('')
  }
}
