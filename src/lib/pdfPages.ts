import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'

// Keep the previous bitmap visible until the replacement has finished rendering.
function paint(pdf: PDFDocumentProxy, sheet: HTMLElement, width: number, error: string) {
  let stale = false
  let page: PDFPageProxy | undefined
  let render: RenderTask | undefined
  pdf
    .getPage(Number(sheet.dataset.page))
    .then(async (entry) => {
      if (stale) return
      page = entry
      const natural = entry.getViewport({ scale: 1 })
      sheet.style.aspectRatio = String(natural.width / natural.height)
      const scale = Math.min(
        (width * Math.max(1, devicePixelRatio)) / natural.width,
        4800 / Math.max(natural.width, natural.height),
      )
      const viewport = entry.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      render = entry.render({ canvas, viewport })
      await render.promise
      if (!stale) sheet.replaceChildren(canvas)
    })
    .catch(() => {
      if (!stale) sheet.textContent = error
    })
  return () => {
    stale = true
    render?.cancel()
    page?.cleanup()
  }
}

export function observePages(
  area: HTMLElement,
  pdf: PDFDocumentProxy,
  onPage: (page: number) => void,
  error: string,
) {
  const stack = area.firstElementChild as HTMLElement
  const sheets = Array.from(stack.querySelectorAll<HTMLElement>('[data-page]'))
  // Only nearby pages hold a canvas. Their measured aspect ratios stay in
  // the layout so scrolling back needs no document-wide reflow.
  const active = new Map<HTMLElement, () => void>()
  const nearby = new IntersectionObserver(
    (entries) => {
      const size = stack.clientWidth
      for (const entry of entries) {
        const sheet = entry.target as HTMLElement
        if (!entry.isIntersecting && !active.has(sheet)) continue
        active.get(sheet)?.()
        if (entry.isIntersecting && size) {
          active.set(sheet, paint(pdf, sheet, size, error))
        } else {
          active.delete(sheet)
          sheet.replaceChildren()
        }
      }
    },
    { root: area, rootMargin: '480px 0px' },
  )
  for (const sheet of sheets) nearby.observe(sheet)

  let width = 0
  let index = 0
  let fraction = 0
  let timer: number
  function position() {
    if (!area.clientHeight || !stack.clientWidth) return
    const middle = area.clientHeight / 2
    // Anchor zoom and panel resizing to the same point on the same page.
    if (width && width !== stack.clientWidth && area.scrollTop > 0) {
      const anchor = sheets[index]
      area.scrollTop = anchor.offsetTop + fraction * anchor.offsetHeight - middle
    }
    if (width !== stack.clientWidth) {
      if (width) {
        clearTimeout(timer)
        timer = window.setTimeout(() => {
          for (const [sheet, cancel] of active) {
            cancel()
            active.set(sheet, paint(pdf, sheet, width, error))
          }
        }, 100)
      }
      width = stack.clientWidth
    }
    const y = area.scrollTop + middle
    let lo = 0
    let hi = sheets.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (sheets[mid].offsetTop <= y) lo = mid
      else hi = mid
    }
    index = lo
    fraction = (y - sheets[index].offsetTop) / sheets[index].offsetHeight
    const bottom = area.scrollTop + area.clientHeight >= area.scrollHeight - 1
    onPage(area.scrollTop <= 0 ? 1 : bottom ? sheets.length : index + 1)
  }
  area.addEventListener('scroll', position)
  const resize = new ResizeObserver(position)
  resize.observe(area)
  resize.observe(stack)
  return {
    destroy() {
      clearTimeout(timer)
      resize.disconnect()
      nearby.disconnect()
      area.removeEventListener('scroll', position)
      for (const cancel of active.values()) cancel()
    },
  }
}
