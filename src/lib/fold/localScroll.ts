// Fade only the edges with more content. Leave scroll chaining to the browser.
export function localScroll(node: HTMLElement) {
  if (!node.matches('.timeline > section > .fold-body')) return
  function edges() {
    const range = node.scrollHeight - node.clientHeight
    // At fractional display scales scrollTop can end a fraction of a pixel
    // short of the integer scroll range.
    node.classList.toggle('more-above', node.scrollTop > 1)
    node.classList.toggle('more-below', range - node.scrollTop > 1)
  }
  const observer = new ResizeObserver(edges)
  observer.observe(node)
  node.addEventListener('scroll', edges)
  return {
    destroy() {
      observer.disconnect()
      node.removeEventListener('scroll', edges)
    },
  }
}
