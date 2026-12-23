<script lang="ts">
  import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-svelte'
  import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist'
  import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
  import { t } from './session.svelte'

  GlobalWorkerOptions.workerSrc = worker
  let { content }: { content: string } = $props()
  let doc = $state.raw<PDFDocumentProxy>()
  let failed = $state(false)
  let page = $state(1)
  let zoom = $state(1)
  let width = $state(0)
  let sheet = $state<HTMLDivElement>()
  $effect(() => {
    let stale = false
    const task = getDocument({
      data: Uint8Array.from(atob(content), (v) => v.charCodeAt(0)),
      // Embedded CJK fonts can still require a packed character map.
      cMapUrl: import.meta.env.DEV ? '/node_modules/pdfjs-dist/cmaps/' : '/cmaps/',
      useWasm: false,
      maxImageSize: 24_000_000,
    })
    task.promise
      .then((value) => {
        if (!stale) doc = value
      })
      .catch(() => {
        if (!stale) failed = true
      })
    return () => {
      stale = true
      void task.destroy()
    }
  })
  $effect(() => {
    if (!doc || !width || !sheet) return
    let stale = false
    let cancel: (() => void) | undefined
    const size = width * zoom
    doc
      .getPage(page)
      .then(async (entry) => {
        if (stale) return
        const natural = entry.getViewport({ scale: 1 })
        const scale = Math.min(
          (size * Math.max(1, devicePixelRatio)) / natural.width,
          4800 / Math.max(natural.width, natural.height),
        )
        const viewport = entry.getViewport({ scale })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        canvas.style.width = size + 'px'
        const render = entry.render({ canvas, viewport })
        cancel = () => render.cancel()
        await render.promise
        if (!stale) sheet?.replaceChildren(canvas)
      })
      .catch(() => {
        if (!stale) failed = true
      })
    return () => {
      stale = true
      cancel?.()
    }
  })
</script>

{#if failed}<p>{t('无法预览此 PDF。', 'Cannot preview this PDF.')}</p>
{:else if doc}
  <div class="pages">
    <button title={t('上一页', 'Previous page')} disabled={page <= 1} onclick={() => page--}>
      <ChevronLeft size={15} />
    </button>
    <span>{page} / {doc.numPages}</span>
    <button title={t('下一页', 'Next page')} disabled={page >= doc.numPages} onclick={() => page++}>
      <ChevronRight size={15} />
    </button>
    <button title={t('缩小', 'Zoom out')} disabled={zoom <= 0.75} onclick={() => (zoom -= 0.25)}>
      <Minus size={15} />
    </button>
    <button title={t('适应宽度', 'Fit width')} onclick={() => (zoom = 1)}>
      {Math.round(zoom * 100)}%
    </button>
    <button title={t('放大', 'Zoom in')} disabled={zoom >= 3} onclick={() => (zoom += 0.25)}>
      <Plus size={15} />
    </button>
  </div>
  <div class="sheet" bind:this={sheet} bind:clientWidth={width}></div>
{:else}<p>{t('正在读取…', 'Loading…')}</p>{/if}

<style>
  .pages {
    position: sticky;
    top: -17px;
    left: 0;
    background: var(--bg);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 5px 0;
    margin: -8px 0 10px;
  }
  .pages,
  p {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  button {
    padding: 5px;
  }
  .sheet :global(canvas) {
    display: block;
    margin: auto;
    box-shadow: var(--shadow);
  }
</style>
