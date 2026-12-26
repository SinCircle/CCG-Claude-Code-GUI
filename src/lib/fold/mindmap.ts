// Mermaid's indentation describes a tree. Pack whole subtrees on either
// side of the root, keeping sibling order and reserving space for wrapped text.
type Branch = {
  indent: number
  label: string
  children: Branch[]
  lines: string[]
  width: number
  height: number
  span: number
}

function readTree(source: string) {
  const path: Branch[] = []
  for (const line of source.split(/\r?\n/).slice(1)) {
    const raw = line.trim()
    if (!raw || raw.startsWith('%%')) continue
    const indent = line.replaceAll('\t', '    ').search(/\S/)
    const shape = /^[\w-]*(?:\(\((.+)\)\)|\((.+)\)|\[(.+)\]|\{\{(.+)\}\})$/.exec(raw)
    const label = (shape?.slice(1).find(Boolean) ?? raw).replace(/^"(.+)"$/, '$1').trim()
    if (!label || label.length > 96 || raw.startsWith('::')) return
    while (path.length && path.at(-1)!.indent >= indent) {
      if (path.length === 1) return
      path.pop()
    }
    if (path.length >= 10) return
    const node: Branch = { indent, label, children: [], lines: [], width: 0, height: 0, span: 0 }
    path.at(-1)?.children.push(node)
    path.push(node)
  }
  return path[0]?.children.length ? path[0] : undefined
}

const gap = 26
const sum = (nodes: Branch[]) => nodes.reduce((n, b) => n + b.span, 0)
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function mindmap(source: string) {
  const root = readTree(source)
  if (!root) return ''
  const ctx = new OffscreenCanvas(1, 1).getContext('2d')!
  ctx.font = '600 13px "Segoe UI", "Microsoft YaHei UI", sans-serif'
  function measure(node: Branch) {
    let line = ''
    for (const ch of node.label) {
      if (ctx.measureText(line + ch).width > 162) {
        node.lines.push(line)
        line = ''
      }
      line += ch
    }
    node.lines.push(line)
    node.width =
      Math.ceil(Math.max(...node.lines.map((l) => ctx.measureText(l).width))) +
      (node.children.length ? 24 : 12)
    node.height = node.lines.length * 18 + (node.children.length ? 12 : 4)
    node.children.forEach(measure)
    node.span = Math.max(node.height + 8, sum(node.children))
  }
  measure(root)
  const children = root.children
  const half = sum(children) / 2
  let split = 0
  if (children.length > 1 && half > 64) {
    for (let i = 1; i < children.length; i++) {
      if (Math.abs(sum(children.slice(0, i)) - half) < Math.abs(sum(children.slice(0, split)) - half))
        split = i
    }
  }
  let lo = -root.width / 2,
    hi = -lo
  const edges: string[] = [],
    nodes: string[] = []
  function draw(node: Branch, x: number, y: number) {
    const main = node === root
    const box = !!node.children.length
    lo = Math.min(lo, x - node.width / 2)
    hi = Math.max(hi, x + node.width / 2)
    if (box)
      nodes.push(
        `<rect x="${x - node.width / 2}" y="${y - node.height / 2}" width="${node.width}" height="${node.height}" rx="8" fill="${main ? 'color-mix(in srgb,var(--ccg-accent) 10%,var(--ccg-panel))' : 'var(--ccg-hover)'}" stroke="${main ? 'var(--ccg-accent)' : 'var(--ccg-line)'}"/>`,
      )
    node.lines.forEach((line, i) => {
      const baseline = y + (i - (node.lines.length - 1) / 2) * 18 + 4.5
      nodes.push(
        `<text x="${x}" y="${baseline}" font-weight="${box ? 600 : 400}">${escape(line)}</text>`,
      )
    })
  }
  function branch(group: Branch[], x: number, y: number, dir: number) {
    let top = y - sum(group) / 2
    for (const child of group) {
      const mid = top + child.span / 2
      const start = x + dir * gap
      const bend = x + (dir * gap) / 2
      edges.push(`<path d="M${x} ${y} C${bend} ${y} ${bend} ${mid} ${start} ${mid}"/>`)
      draw(child, start + (dir * child.width) / 2, mid)
      branch(child.children, start + dir * child.width, mid, dir)
      top += child.span
    }
  }
  const left = children.slice(0, split),
    right = children.slice(split)
  draw(root, 0, 0)
  branch(left, -root.width / 2, 0, -1)
  branch(right, root.width / 2, 0, 1)
  const w = hi - lo + 16,
    h = Math.max(root.height + 8, sum(left), sum(right)) + 8
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${lo - 8} ${-h / 2} ${w} ${h}" style="background:var(--ccg-panel);font:13px var(--ccg-sans)"><g fill="none" stroke="var(--ccg-muted)" opacity=".52" stroke-width="1.25">${edges.join('')}</g><g text-anchor="middle" fill="var(--ccg-ink)">${nodes.join('')}</g></svg>`
}
