import { cubicInOut, cubicOut, quadOut } from 'svelte/easing'
import { fly, slide } from 'svelte/transition'

function instant() {
  return document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches
}

const turnDuration = 360

// Shared travel and easing keep consecutive pages side by side throughout the turn.
export function pageTurn(node: HTMLElement, side: 'left' | 'right') {
  return fly(node, {
    x: side === 'left' ? '-100%' : '100%',
    duration: instant() ? 0 : turnDuration,
    easing: cubicInOut,
  })
}

export function moveLogo(node: HTMLElement, previousTop: number) {
  if (!node.isConnected || instant()) return
  for (const animation of node.getAnimations()) animation.cancel()
  const delta = previousTop - node.getBoundingClientRect().top
  if (Math.abs(delta) < 1) return
  node.animate(
    { translate: ['0 ' + delta + 'px', '0 0'] },
    { duration: turnDuration, easing: 'cubic-bezier(.8,0,.2,1)' },
  )
}

// A live thought and the status line can hand the same mark to each other
// in a single frame. Do not replay the entrance during that handoff.
const lastMark = new WeakMap<Element, { start: number; end: number }>()
export function showMark(node: HTMLElement) {
  const lane = node.closest('.timeline')
  const prior = lane && lastMark.get(lane)
  const now = performance.now()
  const start = prior && now - prior.end < 100 ? prior.start : now
  const mark = { start, end: Infinity }
  if (lane) lastMark.set(lane, mark)
  if (!instant() && now - start < 180) {
    node.animate(
      { opacity: [0, 1], scale: [0.88, 1] },
      { duration: 180, delay: start - now, easing: 'cubic-bezier(.22,.72,.2,1)' },
    )
  }
  return {
    destroy() {
      mark.end = performance.now()
    },
  }
}

export function showTool(node: HTMLElement) {
  if (instant()) return
  node.animate(
    { opacity: [0.35, 1], scale: [0.92, 1], filter: ['blur(2px)', 'blur(0)'] },
    { duration: 160, easing: 'cubic-bezier(.22,.72,.2,1)' },
  )
}

export function swapIcon(_node: HTMLElement) {
  return {
    duration: instant() ? 0 : 190,
    // Show the incoming shape early, even when another switch interrupts
    // this one. Compensate for compositing two translucent silhouettes.
    easing: quadOut,
    css: (t: number, u: number) =>
      `opacity:${t * (1 + 0.4 * u)};filter:blur(${2.6 * u * u}px);transform:scale(${1 - 0.08 * u})`,
  }
}

// Change playback speed together for all paths, retaining their offsets
// and current frames. No JS ticks are needed once the new speed settles.
export function paceTool(node: HTMLElement, coasting: boolean) {
  let frame = 0
  function pace(slow: boolean, initial = false) {
    cancelAnimationFrame(frame)
    if (initial && !slow) return
    const loops = node
      .getAnimations({ subtree: true })
      .filter((a) => a instanceof CSSAnimation && a.effect?.getTiming().iterations === Infinity)
    if (!loops.length) return
    const from = loops[0].playbackRate
    const to = slow ? 1 / 3 : 1
    const start = performance.now()
    const duration = slow ? 520 : 180
    function step(now: number) {
      const t = Math.max(0, Math.min(1, (now - start) / duration))
      const speed = from + (to - from) * t * t * (3 - 2 * t)
      for (const loop of loops) loop.updatePlaybackRate(speed)
      if (t < 1) frame = requestAnimationFrame(step)
    }
    if (initial || instant()) step(start + duration)
    else frame = requestAnimationFrame(step)
  }
  pace(coasting, true)
  return {
    update: (slow: boolean) => pace(slow),
    destroy: () => cancelAnimationFrame(frame),
  }
}

// A replacement tool already occupies this line. Retaining the old status
// until an outro completes would add an extra row and shift a pinned reply.
export function leaveStatus(node: HTMLElement) {
  // Svelte reuses an interrupted outro's options. Recheck on every exit.
  return () => ({
    duration: instant() || node.parentElement?.querySelector('.summary.live') ? 0 : 125,
    easing: quadOut,
    css: (t: number) => 'opacity:' + t,
  })
}

// Motion starts at the invoking edge. Use individual transform properties so
// layout transforms (notably the centered toast) keep their original anchors.
const surfaces = {
  dialog: { duration: 240, y: 0, scale: 0 },
  menu: { duration: 196, y: 4, scale: 0.012 },
  context: { duration: 166, y: 0, scale: 0.018 },
  hint: { duration: 152, y: 3, scale: 0 },
  toast: { duration: 196, y: -5, scale: 0 },
  scrim: { duration: 195, y: 0, scale: 0 },
}

export function surface(_node: HTMLElement, kind: keyof typeof surfaces) {
  const { duration, y, scale } = surfaces[kind]
  return ({ direction }: { direction: 'in' | 'out' } = { direction: 'in' }) => {
    const entering = direction === 'in'
    return {
      duration: instant() ? 0 : entering ? duration : Math.round(duration * 0.6),
      easing: quadOut,
      css: (t: number, u: number) =>
        !y && !scale
          ? `opacity:${t}`
          : `opacity:${t}; translate:0 ${y * u * u}px; scale:${1 - scale * u * u}`,
    }
  }
}

// The review sheet shares a bottom edge with the editor. Leave its outgoing
// content in place while the parent measures and resizes to the next sheet.
export function dockSwap(_node: HTMLElement) {
  if (instant()) return { duration: 0 }
  return {
    duration: 200,
    easing: quadOut,
    css: (t: number, u: number) =>
      `opacity:${t * t};transform-origin:bottom center;scale:${1 - u * 0.008}`,
  }
}

// The header, transcript and drawer share one CSS transition. Keep the inert
// drawer mounted for the exit so a reversal can continue from the same frame.
export function drawer(_node: HTMLElement) {
  return { duration: instant() ? 0 : 210 }
}

// Only reserve the docked width in the flex row. A maximized panel overlaps
// the transcript and can slide out or reverse while it is resizing.
export function panelSlide(_node: HTMLElement) {
  if (instant()) return { duration: 0 }
  return {
    duration: 210,
    easing: cubicOut,
    css: (t: number, u: number) =>
      `margin-right: calc(${-u} * var(--panel-size));` +
      `margin-left: calc(${t} * (var(--side-size) - var(--panel-size)))`,
  }
}

// Use the same timing for a disclosure and rows added while it is open.
const disclosureDuration = 185

export function afterDisclosure(work: () => void) {
  window.setTimeout(work, instant() ? 0 : disclosureDuration)
}

// Project order follows the newest remaining chat. Only a deletion can
// reorder projects while their children are also collapsing. Measure the
// displacement once, leaving the height changes to the normal disclosure.
export function trackReorder(list: HTMLElement) {
  if (instant()) return
  const before = Array.from(list.querySelectorAll<HTMLElement>('.project-group'), (node) => ({
    node,
    top: node.getBoundingClientRect().top,
  }))
  return () => {
    const moves = before
      .filter(({ node }) => node.isConnected)
      .map(({ node, top }) => ({
        node,
        dy: top - node.getBoundingClientRect().top,
      }))
    for (const { node, dy } of moves) {
      if (Math.abs(dy) < 1) continue
      node.animate(
        { translate: ['0 ' + dy + 'px', '0 0'] },
        {
          duration: disclosureDuration,
          easing: 'cubic-bezier(.22,.72,.2,1)',
        },
      )
    }
  }
}

export function resizeDisclosure(node: HTMLElement, from: number) {
  if (instant()) return
  const to = node.getBoundingClientRect().height
  if (Math.abs(from - to) < 1) return
  return node.animate(
    { height: [from + 'px', to + 'px'] },
    { duration: disclosureDuration, easing: 'cubic-bezier(.22,.72,.2,1)' },
  )
}

export function disclose(node: HTMLElement, skip = false) {
  // Svelte supplies {} for an unparameterized transition directive.
  if (skip === true || instant()) return { duration: 0 }
  return slide(node, { duration: disclosureDuration, easing: cubicOut })
}

// A summary can absorb new rows without mounting again. Read its destination
// keys from the current projection, and animate the summary itself only once.
const targets = new WeakMap<HTMLElement, () => ReadonlySet<number>>()
export function foldTargets(lane: HTMLElement, keys: () => ReadonlySet<number>) {
  targets.set(lane, keys)
}

const folds = new WeakMap<HTMLElement, Set<number>>()
export function foldTurn(node: HTMLElement, rows: number | readonly { key: number }[]) {
  const lane = node.parentElement
  if (!lane?.matches('.timeline:not(.embedded)') || instant()) return { duration: 0 }
  const leaving = folds.get(lane) ?? new Set<number>()
  folds.set(lane, leaving)
  if (typeof rows === 'number') leaving.add(Math.abs(rows))
  return () => {
    folds.delete(lane)
    const matched =
      typeof rows === 'number'
        ? targets.get(lane)?.().has(Math.abs(rows))
        : rows.some((row) => leaving.has(row.key))
    if (!matched) return { duration: 0 }
    const height = node.getBoundingClientRect().height
    return {
      duration: disclosureDuration,
      easing: cubicOut,
      // Include the flex gap in the transition so detaching a row costs no space.
      css: (t: number, u: number) =>
        `overflow:clip;min-height:0;height:${height * t}px;opacity:${t};margin-bottom:calc(-${u} * var(--turn-gap))`,
    }
  }
}
