type Caption = { id: string | number; label: string; lang: string }
const timing = { duration: 260, easing: 'cubic-bezier(.31,.04,.18,1)' }

// Keep the counters and chevron in normal flex flow. Only the live caption
// observes its last painted width, including any interrupted transition.
export function toolMotion(slot: HTMLElement, read: () => Caption | undefined) {
  const incoming = slot.querySelector<HTMLElement>('.roll-in')!
  let last: Caption | undefined
  let outgoing: HTMLElement | undefined
  let rise: Animation | undefined
  let exit: Animation | undefined
  let resize: Animation | undefined
  let observer: ResizeObserver | undefined
  let width = 0

  function clearRoll() {
    rise?.cancel()
    exit?.cancel()
    rise = exit = undefined
    outgoing?.remove()
    outgoing = undefined
  }
  function clearSize() {
    resize?.cancel()
    resize = undefined
    slot.classList.remove('resizing')
  }

  function reset() {
    observer?.disconnect()
    observer = undefined
    width = 0
    clearRoll()
    clearSize()
  }

  $effect(() => {
    const next = read()
    const prior = last
    last = next
    if (!next) {
      reset()
      return
    }
    if (!prior || prior.lang !== next.lang) {
      reset()
      observer = new ResizeObserver(([entry]) => {
        width = entry.contentRect.width
      })
      observer.observe(slot)
      return
    }
    if (next.label === prior.label) {
      // Two consecutive tools can have the same temporary label until
      // their description arrives. Preserve the last visible identity.
      last = prior
      return
    }
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      clearRoll()
      clearSize()
      return
    }
    const roll = prior.id !== next.id && (!rise || !next.label || Number(rise.currentTime) >= 110)
    const start = roll && rise ? getComputedStyle(incoming) : undefined
    const transform = start?.transform || 'translateY(0)'
    const opacity = start?.opacity || '1'
    clearSize()
    const target = slot.getBoundingClientRect().width
    // Empty labels enter and leave at zero width. Hidden nonempty ones have no layout to animate.
    if ((prior.label && !width) || (next.label && !target)) {
      clearRoll()
      return
    }
    if (Math.abs(width - target) > 0.5) {
      // Soften the moving edge only while there is text to uncover.
      const full = '100% 100%, calc(100% + 10px) 100%'
      const edge = '100% 100%, 100% 100%'
      slot.classList.add('resizing')
      resize = slot.animate(
        { width: [width + 'px', target + 'px'], maskSize: [full, edge, edge, full] },
        timing,
      )
      resize.onfinish = (event) => {
        if (event.target === resize) clearSize()
      }
    }
    if (!roll) return
    clearRoll()
    // Generated content keeps the outgoing caption out of selection,
    // the accessible name and the button's textContent.
    outgoing = document.createElement('span')
    outgoing.className = 'roll-out'
    outgoing.setAttribute('aria-hidden', 'true')
    outgoing.dataset.label = prior.label
    slot.append(outgoing)
    exit = outgoing.animate(
      [
        { transform, opacity },
        { transform: 'translateY(-100%)', opacity: 0 },
      ],
      { ...timing, fill: 'forwards' },
    )
    rise = incoming.animate(
      [
        { transform: 'translateY(100%)', opacity: 0 },
        { transform: 'translateY(0)', opacity: 1 },
      ],
      timing,
    )
    rise.onfinish = (event) => {
      if (event.target === rise) clearRoll()
    }
  })
  return { destroy: reset }
}
