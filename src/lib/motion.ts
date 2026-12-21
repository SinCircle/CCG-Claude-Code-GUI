import { cubicOut, quadOut } from 'svelte/easing'
import { slide } from 'svelte/transition'

function instant() {
  return document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches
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

// Only animate an explicit disclosure, never the individual lines arriving inside it.
export function disclose(node: HTMLElement, skip = false) {
  // Svelte supplies {} for an unparameterized transition directive.
  if (skip === true || instant()) return { duration: 0 }
  return slide(node, { duration: 185, easing: cubicOut })
}
