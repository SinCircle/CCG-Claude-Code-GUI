// Use the same top layer as context menus, outside the scrolling settings pane.
export function anchorMenu(
  list: HTMLElement,
  trigger: HTMLElement,
  close: () => void,
  align: 'left' | 'right' | 'side' = 'right',
) {
  if (typeof list.showPopover === 'function') {
    list.popover = 'manual'
    list.showPopover()
  }
  const rect = trigger.getBoundingClientRect()
  const margin = 7
  const gap = 4
  const edge = innerWidth - margin - list.offsetWidth
  const sideGap = 10
  if (
    align === 'side' &&
    (rect.right + sideGap <= edge || rect.left - sideGap >= list.offsetWidth + margin)
  ) {
    const right = rect.right + sideGap <= edge
    list.style.maxHeight = innerHeight - 2 * margin + 'px'
    list.style.left = (right ? rect.right + sideGap : rect.left - list.offsetWidth - sideGap) + 'px'
    const top = Math.max(margin, Math.min(rect.top - 6, innerHeight - margin - list.offsetHeight))
    list.style.top = top + 'px'
    list.style.transformOrigin = (right ? 'left ' : 'right ') + (rect.top - top + rect.height / 2) + 'px'
  } else {
    const below = innerHeight - rect.bottom - margin - gap
    const above = rect.top - margin - gap
    const flip = list.offsetHeight > below && above > below
    list.style.maxHeight = (flip ? above : below) + 'px'
    list.style.top = (flip ? rect.top - gap - list.offsetHeight : rect.bottom + gap) + 'px'
    const x = align === 'right' ? rect.right - list.offsetWidth : rect.left
    list.style.left = Math.max(margin, Math.min(x, edge)) + 'px'
    list.style.transformOrigin = (align === 'right' ? 'right' : 'left') + (flip ? ' bottom' : ' top')
  }

  const outside = (event: Event) => {
    const target = event.target as Node
    if (!trigger.contains(target) && !list.contains(target)) close()
  }
  const controller = new AbortController()
  const capture = { capture: true, signal: controller.signal }
  document.addEventListener('pointerdown', outside, capture)
  document.addEventListener('focusin', outside, capture)
  document.addEventListener('scroll', outside, capture)
  window.addEventListener('blur', close, { signal: controller.signal })
  window.addEventListener('resize', close, { signal: controller.signal })
  return { destroy: () => controller.abort() }
}
