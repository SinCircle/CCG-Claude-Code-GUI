<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { Minus, Plus, X, Maximize } from 'lucide-svelte'
  import { t } from './session.svelte'
  import { imageFilePath, zoomImage } from './inlineImages'
  import { basename } from './claude'
  import type { Preview } from './documentTypes'

  let viewer: HTMLDialogElement
  type Photo = { src: string; alt: string; path?: string; w: number; h: number }
  let image = $state.raw<Photo>()
  let pending: Photo | undefined
  let smoothZoom = $state(false)
  let scale = $state(1)
  let x = $state(0),
    y = $state(0)
  let width = $state(innerWidth),
    height = $state(innerHeight)
  let dragging = $state(false)
  let startX = 0,
    startY = 0
  const fit = $derived(image ? Math.min((width - 48) / image.w, (height - 120) / image.h, 3) : 1)
  function reset(animate = false) {
    smoothZoom = animate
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
  function zoom(factor: number, cx = 0, cy = 0, animate = true) {
    smoothZoom = animate
    const before = scale
    scale = Math.max(1, Math.min(16, scale * factor))
    pan(cx - ((cx - x) * scale) / before, cy - ((cy - y) * scale) / before)
  }
  function afterFade() {
    return Promise.allSettled(viewer.getAnimations().map((a) => a.finished))
  }
  async function releaseImage() {
    const previous = image
    await afterFade()
    if (viewer && !viewer.open && !pending && image === previous) image = undefined
  }
  function open(event: MouseEvent) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return
    const img = zoomImage(event.target)
    if (!img || !img.naturalWidth || !img.naturalHeight) return
    event.preventDefault()
    event.stopPropagation()
    const src = img.currentSrc || img.src
    const next = {
      src,
      alt: img.alt,
      path: imageFilePath(img),
      w: img.naturalWidth,
      h: img.naturalHeight,
    }
    void display(next, () => img.isConnected)
  }
  export async function showFile(file: Preview, current: () => boolean) {
    const next = { src: file.content, path: file.path, alt: basename(file.path), w: 0, h: 0 }
    pending = next
    const img = new Image()
    img.src = next.src
    const decoded = await img.decode().then(
      () => true,
      () => false,
    )
    if (pending !== next) return
    if (!current() || !decoded) {
      pending = undefined
      void releaseImage()
      if (!decoded) throw Error('Image decode failed')
      return
    }
    next.w = img.naturalWidth
    next.h = img.naturalHeight
    await display(next, current)
  }
  async function display(next: Photo, current: () => boolean) {
    const { src } = next
    pending = next
    // A second click can arrive while the previous bitmap is still visible.
    // Reverse in place for the same picture, or finish fading before swapping.
    if (image && image.src !== src) await afterFade()
    if (pending !== next) return
    if (image?.src !== src) reset()
    // Identical pixels can belong to different files, or to a pasted copy.
    image = next
    await tick()
    if (pending !== next) return
    const bitmap = viewer?.querySelector('img')
    const ready = await bitmap?.decode().then(
      () => true,
      () => false,
    )
    if (pending !== next) return
    pending = undefined
    if (ready && viewer?.isConnected && current()) viewer.showModal()
    else image = undefined
  }
  function key(event: KeyboardEvent) {
    if (!viewer.open) {
      if (pending && event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        pending = undefined
        void releaseImage()
      }
      return
    }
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
        reset(true)
        break
      default:
        return
    }
    event.preventDefault()
  }
  onMount(() => {
    const listeners = new AbortController()
    const signal = listeners.signal
    // Let the window's drag handler consume a release over the same reference first.
    document.addEventListener('click', open, { capture: true, signal })
    window.addEventListener('keydown', key, { capture: true, signal })
    viewer.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        zoom(Math.exp(-e.deltaY * 0.002), e.clientX - width / 2, e.clientY - height / 2, false)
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
        smoothZoom = false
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
          scale > 1 ? reset(true) : zoom(2, e.clientX - width / 2, e.clientY - height / 2)
      },
      { signal },
    )
    return () => {
      pending = undefined
      listeners.abort()
    }
  })
</script>

<svelte:window bind:innerWidth={width} bind:innerHeight={height} onresize={() => reset()} />
<dialog
  bind:this={viewer}
  class="image-viewer"
  aria-label={t('查看图片', 'Image viewer')}
  onclose={releaseImage}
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
      data-image-path={image.path}
      class:smoothZoom
      class:dragging
      class:large={scale > 1}
      style:width={image.w * fit + 'px'}
      style:height={image.h * fit + 'px'}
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
        onclick={() => reset(true)}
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
    color: white;
    touch-action: none;
    --veil: rgb(12 12 13 / 85%);
    opacity: 0;
    transition:
      opacity var(--modal-time) var(--ease-out),
      display var(--modal-time) allow-discrete,
      overlay var(--modal-time) allow-discrete;
  }
  .image-viewer[open] {
    opacity: 1;
  }
  .image-viewer[open] img {
    scale: 1;
  }
  @starting-style {
    .image-viewer[open] {
      opacity: 0;
    }
    .image-viewer[open] img {
      scale: 0.982;
    }
  }
  img {
    display: block;
    scale: 0.982;
    transition: scale var(--modal-time) var(--ease-out);
    background: #242423;
    user-select: none;
    cursor: zoom-in;
    max-width: none;
  }
  img.smoothZoom {
    transition-property: scale, transform;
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
