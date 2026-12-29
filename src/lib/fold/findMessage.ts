import { tick } from 'svelte'
import type { RowHit } from '../chatLibrary'

// Highlight text without inserting markup into Markdown, code or the selection.
export function followHit(root: HTMLElement, hit: RowHit, term: string) {
  let current = true
  let target: HTMLElement | null = null
  async function locate() {
    await tick()
    if (!current) return
    const selector = hit.tool
      ? '[data-call="' + CSS.escape(hit.tool) + '"]'
      : '[data-message="' + hit.key + '"]'
    target = root.querySelector<HTMLElement>(selector)
    if (!target) return
    if (hit.tool || target.matches('.notice.error')) {
      target
        .querySelector<HTMLButtonElement>(
          hit.tool ? '.line[aria-expanded="false"]' : 'button[aria-expanded="false"]',
        )
        ?.click()
      await tick()
    }
    if (!current) return
    target.classList.add('find-target')
    const nodes = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
    const ranges: Range[] = []
    const needle = term.toLowerCase()
    while (nodes.nextNode() && ranges.length < 200) {
      const text = nodes.currentNode.textContent?.toLowerCase() || ''
      for (
        let start = text.indexOf(needle);
        start >= 0;
        start = text.indexOf(needle, start + needle.length)
      ) {
        if (start + term.length > (nodes.currentNode.textContent?.length ?? 0)) break
        const range = new Range()
        range.setStart(nodes.currentNode, start)
        range.setEnd(nodes.currentNode, start + term.length)
        ranges.push(range)
      }
    }
    if (ranges.length && typeof Highlight !== 'undefined')
      CSS.highlights.set('ccg-message', new Highlight(...ranges))
    const animations: Animation[] = []
    for (let node: HTMLElement | null = target; node && node !== root; node = node.parentElement) {
      animations.push(...node.getAnimations())
    }
    if (animations.length)
      await Promise.allSettled(
        animations
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
          .map((a) => a.finished),
      )
    if (!current || !target.isConnected) return
    const focus = ranges[0]?.startContainer.parentElement ?? target
    focus.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const box = ranges[0]?.getBoundingClientRect()
    const scroll = root.closest('.scroll')
    if (box?.height && scroll) {
      const bounds = scroll.getBoundingClientRect()
      if (box.top < bounds.top || box.bottom > bounds.bottom)
        scroll.scrollTop += box.top - bounds.top - bounds.height / 2
    }
  }
  void locate()
  return () => {
    current = false
    target?.classList.remove('find-target')
    CSS.highlights?.delete('ccg-message')
  }
}
