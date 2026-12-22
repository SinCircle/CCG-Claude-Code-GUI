// Fade only the edges with more content. Leave scroll chaining to the browser.
export function localScroll(node: HTMLElement, list?: HTMLElement) {
  if (!node.matches('.timeline > section > .fold-body')) return
  const range = () => node.scrollHeight - node.clientHeight
  let lastBottom = range()
  function edges() {
    // At fractional display scales scrollTop can end a fraction of a pixel
    // short of the integer scroll range.
    node.classList.toggle('more-above', node.scrollTop > 1)
    node.classList.toggle('more-below', range() - node.scrollTop > 1)
  }
  // At the height limit only the list grows. Keep its last row in view
  // until the reader scrolls away from the bottom.
  const observer = new ResizeObserver((entries) => {
    // Compare with the previous frame. The new row has already grown.
    const pinned = node.scrollTop >= lastBottom - 1
    lastBottom = range()
    if (pinned && list && entries.some((entry) => entry.target === list)) {
      // Opening a result grows the same list. Keep the inspected heading in view.
      if (!list.querySelector('[aria-expanded="true"]')) node.scrollTop = lastBottom
    }
    edges()
  })
  observer.observe(node)
  if (list) observer.observe(list)
  node.addEventListener('scroll', edges)
  return {
    update(next?: HTMLElement) {
      if (list) observer.unobserve(list)
      list = next
      if (list) observer.observe(list)
    },
    destroy() {
      observer.disconnect()
      node.removeEventListener('scroll', edges)
    },
  }
}
