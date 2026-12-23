// Use the same top layer as context menus, outside the scrolling settings pane.
export function anchorMenu(
  list: HTMLElement,
  trigger: HTMLElement,
  close: () => void,
  align: 'left' | 'right' = 'right',
) {
  if (typeof list.showPopover === 'function') {
    list.popover = 'manual'
    list.showPopover()
  }
  const rect = trigger.getBoundingClientRect()
  const margin = 7
  const gap = 4
  const below = innerHeight - rect.bottom - margin - gap
  const above = rect.top - margin - gap
  const flip = list.offsetHeight > below && above > below
  list.style.maxHeight = (flip ? above : below) + 'px'
  list.style.top = (flip ? rect.top - gap - list.offsetHeight : rect.bottom + gap) + 'px'
  const x = align === 'left' ? rect.left : rect.right - list.offsetWidth
  list.style.left = Math.max(margin, Math.min(x, innerWidth - margin - list.offsetWidth)) + 'px'
  list.style.transformOrigin = align + (flip ? ' bottom' : ' top')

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
