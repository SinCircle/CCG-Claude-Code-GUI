import { instant } from '../motion'

const timing = { duration: 210, easing: 'cubic-bezier(.22,.72,.2,1)' }
const movingLines = new WeakMap<HTMLElement, Animation>()

function liveRow(node: Element | null) {
  if (node?.matches('.status:not([inert])')) return node
  return node?.querySelector(':scope > .summary.live')
}

// The same keyed articles move from below the working line to above it.
// Sample the current pulse before Svelte removes aria-busy and the CSS loop.
export function trackSteers(lane: HTMLElement, waiting: readonly { uuid: string }[]) {
  const taken = [...lane.querySelectorAll<HTMLElement>(':scope > [data-waiting]')].filter(
    (node) => !waiting.some((event) => event.uuid === node.dataset.waiting),
  )
  if (!taken.length || instant()) return
  const before = lane.getBoundingClientRect()
  const prior = liveRow(taken[0].previousElementSibling)
  const top = prior?.getBoundingClientRect().top
  const alpha = prior ? Number(getComputedStyle(prior).opacity) : 0
  // A second receipt can overtake the first. Keep the painted position,
  // then measure the new destination without the previous translation.
  movingLines.get(lane)?.cancel()
  const snapshots = taken.map((node) => {
    const bubble = node.querySelector<HTMLElement>('.prompt')
    return {
      node,
      y: node.getBoundingClientRect().top,
      bubble,
      opacity: bubble ? Number(getComputedStyle(bubble).opacity) : 1,
    }
  })
  return () => {
    const last = taken[taken.length - 1]
    if (!lane.isConnected || !last.isConnected || last.hasAttribute('data-waiting') || instant()) return
    const after = lane.getBoundingClientRect()
    const next = liveRow(last.nextElementSibling)
    let room = Infinity
    for (const { node, y, bubble, opacity } of snapshots) {
      if (!node.isConnected) continue
      const rect = node.getBoundingClientRect()
      room = Math.min(room, rect.left)
      const dy = y - rect.top
      if (Math.abs(dy) > 0.5 && Math.abs(dy) < 80)
        node.animate({ translate: ['0 ' + dy + 'px', '0 0'] }, timing)
      if (bubble && opacity < 1) bubble.animate({ opacity: [opacity, 1] }, timing)
    }
    if (!next) return
    // If the tool remains as a transcript row, a new status takes up space.
    // Grow that gap in flow so bottom-follow and the remaining queue agree.
    const growth = after.height - before.height
    if (growth > 0.5 && growth < 64) last.animate({ marginBottom: [-growth + 'px', '0px'] }, timing)
    const moving = top != null && (prior === next || !prior?.isConnected)
    const dy = moving ? top - next.getBoundingClientRect().top : 0
    const end = next.lastElementChild?.getBoundingClientRect().right ?? Infinity
    // Never sweep a long status through the text of a wide or multiline prompt.
    const slide = moving && end + 8 < room && Math.abs(dy) <= 96
    const animation = next.animate(
      slide
        ? { translate: ['0 ' + dy + 'px', '0 0'], opacity: [alpha, 1] }
        : { opacity: end + 8 < room ? [0, 1] : [0, 0, 1] },
      timing,
    )
    movingLines.set(lane, animation)
    // The first tool can replace the provisional status a frame after the
    // receipt. Transfer the same animation and its elapsed time to that row.
    const observer = new MutationObserver(() => {
      const row = liveRow(last.nextElementSibling)
      if (row && animation.effect instanceof KeyframeEffect && row !== animation.effect.target)
        animation.effect.target = row
    })
    observer.observe(lane, { childList: true })
    animation.onfinish = animation.oncancel = () => {
      observer.disconnect()
      if (movingLines.get(lane) === animation) movingLines.delete(lane)
    }
  }
}
