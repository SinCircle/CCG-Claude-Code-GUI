<script lang="ts">
  import { X } from 'lucide-svelte'
  import type { Attachment, Lang } from './claude'
  import { imageLabel } from './inlineImages'

  let {
    files,
    names,
    paths,
    lang,
    locked = false,
    onremove,
  }: {
    files: (Attachment | string)[]
    names?: (string | undefined)[]
    paths?: (string | undefined)[]
    lang: Lang
    locked?: boolean
    onremove?: (n: number) => void
  } = $props()
  const zh = $derived(lang === 'zh')
  let touchIndex = $state<number>()
  let strip: HTMLDivElement

  $effect(() => {
    if (files.length < 2) return
    const row = strip
    const listeners = new AbortController()
    const { signal } = listeners
    function edges() {
      const remaining = row.scrollWidth - row.clientWidth - row.scrollLeft
      row.classList.toggle('before', row.scrollLeft > 1)
      row.classList.toggle('after', remaining > 1)
    }
    const resize = new ResizeObserver(edges)
    resize.observe(row)
    row.addEventListener('load', edges, { capture: true, signal })
    row.addEventListener('scroll', edges, { signal })

    // Let touchpads and touchscreens pan natively. A regular mouse wheel
    // scrolls the strip only while there is room in that direction.
    row.addEventListener(
      'wheel',
      (e) => {
        if (e.deltaX || !e.deltaY || e.ctrlKey || e.shiftKey || !e.cancelable) return
        const end = row.scrollWidth - row.clientWidth
        if (e.deltaY > 0 ? row.scrollLeft >= end - 1 : row.scrollLeft <= 1) return
        e.preventDefault()
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? row.clientWidth : 1
        row.scrollLeft += e.deltaY * unit
      },
      { passive: false, signal },
    )

    return () => {
      listeners.abort()
      resize.disconnect()
      row.classList.remove('before', 'after')
    }
  })

  function drag(e: PointerEvent) {
    if (e.button !== 0 || e.pointerType !== 'mouse' || strip.scrollWidth <= strip.clientWidth) return
    const row = strip
    const origin = row.scrollLeft
    const listeners = new AbortController()
    const { signal } = listeners
    // Capture on the strip only after the drag threshold. A click still
    // targets the thumbnail, but releasing a drag cannot open the viewer.
    window.addEventListener(
      'pointermove',
      (move) => {
        if (move.pointerId !== e.pointerId) return
        const dx = move.clientX - e.clientX
        if (!row.hasPointerCapture(e.pointerId)) {
          // A vertical gesture on a message thumbnail is a drag to the
          // composer. Do not steal its capture on a later diagonal move.
          const dy = Math.abs(move.clientY - e.clientY)
          if (!onremove && dy >= 4 && dy > Math.abs(dx)) return finish()
          if (Math.abs(dx) < 5 || !row.isConnected || !move.buttons) return
          row.setPointerCapture(e.pointerId)
          row.classList.add('dragging')
        }
        row.scrollLeft = origin - dx
      },
      { signal },
    )
    function finish() {
      listeners.abort()
      row.classList.remove('dragging')
    }
    window.addEventListener('pointerup', finish, { signal })
    window.addEventListener('pointercancel', finish, { signal })
    window.addEventListener('blur', finish, { signal })
  }
</script>

<div bind:this={strip} class="strip" class:previews={!!onremove} class:images={!onremove}>
  {#each files as file, i}
    {@const label = imageLabel(i + 1, names?.[i])}
    <div class="file" class:armed={touchIndex === i} data-image={i + 1}>
      <button
        class="thumb"
        type="button"
        data-zoomable
        onpointerdown={drag}
        aria-label={(zh ? '放大图片 ' : 'Enlarge image ') + (i + 1)}
        title={typeof file === 'string' ? label : file.path || label}
      >
        <img
          data-image-path={typeof file === 'string' ? paths?.[i] : file.path}
          src={typeof file === 'string' ? file : file.data}
          loading={onremove ? 'eager' : 'lazy'}
          draggable="false"
          alt={label}
        />
      </button>
      <span class="corner">
        <span class="number" aria-hidden="true"><span>{i + 1}</span></span>
        {#if onremove && !locked}
          <button
            class="remove"
            type="button"
            aria-label={(zh ? '移除图片 ' : 'Remove image ') + (i + 1)}
            onblur={() => (touchIndex = undefined)}
            onclick={(e) => {
              // A touch on the number reveals the action before committing it.
              if ('pointerType' in e && e.pointerType === 'touch' && touchIndex !== i) {
                touchIndex = i
                e.currentTarget.focus({ preventScroll: true })
                return
              }
              touchIndex = undefined
              onremove?.(i + 1)
            }}
          >
            <X size={13} />
          </button>
        {/if}
      </span>
    </div>
  {/each}
</div>

<style>
  .strip {
    /* Leave the overhanging badges inside the scrollport, including the last one. */
    --inset: 4px;
    --corner-space: calc(14px - var(--inset));
    --fade: 22px;
    display: flex;
    gap: var(--corner-space);
    padding: var(--corner-space) var(--corner-space) 0 0;
    min-width: 0;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    /* Tab focus must reveal the whole remove button clear of the edge fade. */
    scroll-padding-inline: calc(var(--fade) + 2 * var(--corner-space));
    scrollbar-width: none;
  }
  .strip:global(.before) {
    --left: var(--fade);
  }
  .strip:global(.after) {
    --right: var(--fade);
  }
  .strip:global(.before),
  .strip:global(.after) {
    mask-image: linear-gradient(
      to right,
      transparent,
      black var(--left, 0px),
      black calc(100% - var(--right, 0px)),
      transparent
    );
  }
  .strip:global(.dragging),
  .strip:global(.dragging) .thumb {
    cursor: grabbing;
  }
  .previews {
    --thumb-height: clamp(64px, 11vh, 84px);
    margin: calc(6px - var(--corner-space)) 5px 11px;
  }
  .images {
    --thumb-height: clamp(80px, 14vh, 110px);
  }
  .images .file:first-child {
    /* Right-align short rows without pushing the first image off-screen. */
    margin-inline-start: auto;
  }
  .file {
    flex: none;
    position: relative;
    /* Constrain the frame, so the bitmap and its controls share the same bounds. */
    min-width: min(68px, 100%);
    max-width: min(100%, 3 * var(--thumb-height));
  }
  .thumb {
    display: block;
    position: relative;
    overflow: hidden;
    width: 100%;
    background: var(--hover);
    border-radius: 10px;
    cursor: zoom-in;
    outline-offset: -2px;
  }
  .thumb::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    border: 1px solid var(--line);
  }
  img {
    display: block;
    width: 100%;
    height: var(--thumb-height);
    object-fit: contain;
  }
  .corner {
    position: absolute;
    top: var(--inset);
    right: var(--inset);
    translate: 50% -50%;
    display: grid;
    place-items: center;
    min-width: 20px;
    height: 20px;
    color: white;
    background: rgb(23 23 22 / 70%);
    border-radius: 20px;
    backdrop-filter: blur(6px);
    pointer-events: none;
    user-select: none;
  }
  .number,
  .remove {
    grid-area: 1 / 1;
    transition:
      opacity 140ms var(--ease-out),
      background-color 140ms var(--ease-out);
  }
  .number {
    width: 100%;
    height: 100%;
    display: grid;
    place-items: center;
    font: 500 11px/1 var(--sans);
    font-variant-numeric: lining-nums tabular-nums;
    padding-inline: 3px;
    opacity: calc(1 - var(--show-remove, 0));
  }
  .number span {
    /* Center the digits themselves, without the font's descender space. */
    text-box: trim-both cap alphabetic;
  }
  .remove {
    width: 100%;
    height: 100%;
    color: inherit;
    border-radius: inherit;
    opacity: var(--show-remove, 0);
    pointer-events: auto;
  }
  .previews .file:is(.armed, :has(.remove:focus-visible)) {
    --show-remove: 1;
  }
  @media (hover: hover) {
    .previews .file:hover:has(.remove) {
      --show-remove: 1;
    }
  }
  .remove:hover {
    color: inherit;
    background: rgb(23 23 22 / 55%);
  }
</style>
