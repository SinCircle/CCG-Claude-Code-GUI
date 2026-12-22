type Content = { list?: HTMLElement; follow: boolean }

// Fade only the edges with more content. Leave scroll chaining to the browser.
export function localScroll(node: HTMLElement, content?: Content) {
  if (!node.matches('.timeline > section > .fold-body')) return
  const gap = () => node.scrollHeight - node.clientHeight - node.scrollTop
  let height = content?.list?.offsetHeight ?? 0
  function edges() {
    // Fractional display scales can leave scrollTop just short of the integer range.
    node.classList.toggle('more-above', node.scrollTop > 1)
    node.classList.toggle('more-below', gap() > 1)
  }
  const observer = new ResizeObserver(() => {
    if (content?.list) {
      // The browser anchors changes to the preview above the list. Only the
      // list's own growth contributes to the distance from its previous end.
      const next = content.list.offsetHeight
      const growth = next - height
      height = next
      if (content.follow && growth > 0 && gap() <= growth + 1) node.scrollTop = node.scrollHeight
    }
    edges()
  })
  observer.observe(node)
  if (content?.list) observer.observe(content.list)
  node.addEventListener('scroll', edges)
  return {
    update(next?: Content) {
      if (content?.list !== next?.list) {
        if (content?.list) observer.unobserve(content.list)
        if (next?.list) observer.observe(next.list)
        height = next?.list?.offsetHeight ?? 0
      }
      content = next
    },
    destroy() {
      observer.disconnect()
      node.removeEventListener('scroll', edges)
    },
  }
}
