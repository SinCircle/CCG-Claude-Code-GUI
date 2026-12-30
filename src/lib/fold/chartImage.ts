// Only the app's data-only Chart markup is serialized. Resolve the desktop's
// theme and layout without copying external stylesheets, images or URLs.
const paint = [
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'font-variant-numeric',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linejoin',
  'paint-order',
]
const layout = [
  'display',
  'box-sizing',
  'width',
  'height',
  'margin',
  'padding',
  'text-align',
  'white-space',
  'text-wrap',
  'overflow-wrap',
  '-webkit-line-clamp',
  '-webkit-box-orient',
  'border-radius',
  'position',
  'top',
  'left',
  'transform',
  'transform-origin',
  'z-index',
  'grid-area',
  'grid-template-columns',
  'grid-template-rows',
  'align-items',
  'align-content',
  'justify-content',
  'gap',
  'flex-direction',
  'flex-wrap',
  'flex-shrink',
]
const styles = [...paint, ...layout]

export function chartImage(card: HTMLElement) {
  const source = card.cloneNode(true) as HTMLElement
  const plot = card.querySelector<HTMLElement>('.plot')
  const extra = plot?.parentElement ? Math.max(0, plot.offsetWidth - plot.parentElement.clientWidth) : 0
  source.style.maxWidth = 'none'
  source.style.width = Math.ceil(card.getBoundingClientRect().width + extra) + 'px'
  source.querySelector('.controls')?.remove()
  for (const hint of source.querySelectorAll('.readout, .hover-only')) hint.remove()
  for (const label of source.querySelectorAll('.targets .outside')) label.classList.remove('outside')
  for (const bar of source.querySelectorAll('.plot rect')) bar.setAttribute('opacity', '0.9')
  for (const dot of source.querySelectorAll('.plot circle')) dot.setAttribute('r', '3.3')
  const heading = source.querySelector<HTMLElement>('.heading')!
  heading.style.padding = '0'
  const legend = source.querySelector<HTMLElement>('.legend')
  if (legend) legend.style.margin = '0'
  const pie = source.querySelector<HTMLElement>('.pie')
  if (pie) pie.style.maxHeight = 'none'

  // Lay out the entire chart at scroll origin, independent of focus, hover
  // and the current scroll position. Never resize the live conversation.
  const frame = document.createElement('div')
  frame.style.cssText =
    'position:fixed;inset:0 auto auto 0;width:0;height:0;overflow:clip;pointer-events:none'
  frame.inert = true
  frame.append(source)
  document.body.append(frame)
  try {
    const width = source.offsetWidth,
      height = source.offsetHeight
    if (!width || !height) throw new Error('Empty chart')
    const copy = source.cloneNode(true) as HTMLElement
    const targets = [copy, ...copy.querySelectorAll<HTMLElement | SVGElement>('*')]
    const nodes = [source, ...source.querySelectorAll('*')]
    for (const [index, node] of nodes.entries()) {
      const css = getComputedStyle(node)
      const out = targets[index]
      out.removeAttribute('style')
      const properties = node instanceof HTMLElement || node instanceof SVGSVGElement ? styles : paint
      for (const prop of properties) out.style.setProperty(prop, css.getPropertyValue(prop))
      if (node instanceof HTMLButtonElement) {
        out.style.border = 'none'
        out.style.appearance = 'none'
      }
    }
    copy.style.border = '1px solid transparent'
    copy.style.borderRadius = '0'
    const content = new XMLSerializer().serializeToString(copy)
    const factor = Math.min(2, 16384 / Math.max(width, height), Math.sqrt(16000000 / (width * height)))
    const w = Math.round(width * factor),
      h = Math.round(height * factor)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${width} ${height}"><foreignObject width="${width}" height="${height}">${content}</foreignObject></svg>`
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    return image
  } finally {
    frame.remove()
  }
}
