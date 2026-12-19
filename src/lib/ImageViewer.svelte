<script lang="ts">
  import { onMount } from 'svelte'
  import { Minus, Plus, X, Maximize } from 'lucide-svelte'
  import { t } from './session.svelte'

  let viewer: HTMLDialogElement
  let image = $state<{ src: string; alt: string; w: number; h: number }>()
  let scale = $state(1)
  let x = $state(0),
    y = $state(0)
  let width = $state(innerWidth),
    height = $state(innerHeight)
  let dragging = $state(false)
  let startX = 0,
    startY = 0
  const fit = $derived(image ? Math.min((width - 48) / image.w, (height - 120) / image.h, 3) : 1)
  function reset() {
    x = y = 0
    scale = 1
    dragging = false
  }
  function pan(dx: number, dy: number) {
    if (!image) return
    const limitX = Math.max(0, (image.w * fit * scale - width + 48) / 2)
    const limitY = Math.max(0, (image.h * fit * scale - height + 120) / 2)
    x = Math.max(-limitX, Math.min(limitX, dx))
    y = Math.max(-limitY, Math.min(limitY, dy))
  }
  function zoom(factor: number, cx = 0, cy = 0) {
    const before = scale
    scale = Math.max(1, Math.min(16, scale * factor))
    pan(cx - ((cx - x) * scale) / before, cy - ((cy - y) * scale) / before)
  }
  function open(event: MouseEvent) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return
    const trigger = event.target.closest('[data-zoomable]')
    const img = trigger?.querySelector('img')
    if (!img || !img.naturalWidth || !img.naturalHeight) return
    event.preventDefault()
    event.stopPropagation()
    reset()
    image = { src: img.currentSrc || img.src, alt: img.alt, w: img.naturalWidth, h: img.naturalHeight }
    viewer.showModal()
  }
  function key(event: KeyboardEvent) {
    if (!viewer.open) return
    event.stopImmediatePropagation()
    switch (event.key) {
      case 'Escape':
        viewer.close()
        break
      case '+':
      case '=':
        zoom(1.3)
        break
      case '-':
        zoom(1 / 1.3)
        break
      case '0':
        reset()
        break
      default:
        return
    }
    event.preventDefault()
  }
  onMount(() => {
    const listeners = new AbortController()
    const signal = listeners.signal
    window.addEventListener('click', open, { capture: true, signal })
    window.addEventListener('keydown', key, { capture: true, signal })
    viewer.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        zoom(Math.exp(-e.deltaY * 0.002), e.clientX - width / 2, e.clientY - height / 2)
      },
      { passive: false, signal },
    )
    viewer.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target === viewer) {
          viewer.close()
          return
        }
        if (!(e.target instanceof HTMLImageElement) || e.button !== 0 || scale <= 1) return
        e.target.setPointerCapture(e.pointerId)
        startX = e.clientX - x
        startY = e.clientY - y
        dragging = true
      },
      { signal },
    )
    viewer.addEventListener(
      'pointermove',
      (e) => {
        if (dragging) pan(e.clientX - startX, e.clientY - startY)
      },
      { signal },
    )
    viewer.addEventListener('lostpointercapture', () => (dragging = false), { signal })
    viewer.addEventListener(
      'dblclick',
      (e) => {
        if (e.target instanceof HTMLImageElement)
          scale > 1 ? reset() : zoom(2, e.clientX - width / 2, e.clientY - height / 2)
      },
      { signal },
    )
    return () => listeners.abort()
  })
</script>

<svelte:window bind:innerWidth={width} bind:innerHeight={height} onresize={reset} />
<dialog
  bind:this={viewer}
  class="image-viewer"
  aria-label={t('查看图片', 'Image viewer')}
  onclose={() => (image = undefined)}
>
  <button
    class="close"
    title={t('关闭', 'Close') + ' · Esc'}
    aria-label={t('关闭', 'Close')}
    onclick={() => viewer.close()}
  >
    <X size={18} />
  </button>
  {#if image}
    <img
      draggable="false"
      src={image.src}
      alt={image.alt}
      class:dragging
      class:large={scale > 1}
      style:width={image.w * fit + 'px'}
      style:transform={'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')'}
    />
    <div class="tools">
      <button
        disabled={scale <= 1}
        title={t('缩小', 'Zoom out')}
        aria-label={t('缩小', 'Zoom out')}
        onclick={() => zoom(1 / 1.3)}
      >
        <Minus size={16} />
      </button>
      <button
        title={t('适应窗口', 'Fit to window')}
        aria-label={t('适应窗口', 'Fit to window')}
        onclick={reset}
      >
        <Maximize size={15} />
      </button>
      <button
        disabled={scale >= 16}
        title={t('放大', 'Zoom in')}
        aria-label={t('放大', 'Zoom in')}
        onclick={() => zoom(1.3)}
      >
        <Plus size={16} />
      </button>
    </div>
  {/if}
</dialog>

<style>
  .image-viewer {
    background: transparent;
    border: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    max-width: none;
    max-height: none;
    overflow: hidden;
    color: white;
    touch-action: none;
  }
  .image-viewer[open] {
    display: grid;
    place-items: center;
  }
  .image-viewer::backdrop {
    background: rgb(12 12 13 / 85%);
  }
  img {
    display: block;
    user-select: none;
    cursor: zoom-in;
    max-width: none;
  }
  img.large {
    cursor: grab;
  }
  img.dragging {
    cursor: grabbing;
  }
  .close,
  .tools {
    position: absolute;
    z-index: 1;
    background: rgb(32 32 32 / 86%);
    border: 1px solid rgb(255 255 255 / 16%);
    border-radius: 24px;
  }
  .close {
    right: 16px;
    top: 16px;
  }
  .tools {
    display: flex;
    bottom: 14px;
    padding: 2px;
  }
  button {
    width: 34px;
    height: 34px;
    color: white;
    border-radius: 50%;
  }
  button:hover:not(:disabled) {
    background: rgb(255 255 255 / 16%);
    color: white;
  }
</style>
