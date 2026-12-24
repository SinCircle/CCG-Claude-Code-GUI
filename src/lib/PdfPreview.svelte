<script lang="ts">
  import { Minus, Plus } from 'lucide-svelte'
  import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist'
  import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
  import { observePages } from './pdfPages'
  import { t } from './session.svelte'

  GlobalWorkerOptions.workerSrc = worker
  let { content }: { content: string } = $props()
  let doc = $state.raw<PDFDocumentProxy>()
  let failed = $state(false)
  let page = $state(1)
  let zoom = $state(1)
  let ratio = $state(1 / Math.SQRT2)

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
      .then(async (value) => {
        const first = await value.getPage(1)
        if (stale) return
        const size = first.getViewport({ scale: 1 })
        ratio = size.width / size.height
        doc = value
      })
      .catch(() => {
        if (!stale) failed = true
      })
    return () => {
      stale = true
      void task.destroy()
    }
  })

  function preview(node: HTMLDivElement, pdf: PDFDocumentProxy) {
    return observePages(
      node,
      pdf,
      (current) => (page = current),
      t('此页无法显示', 'Cannot display this page'),
    )
  }
</script>

{#if failed}<p>{t('无法预览此 PDF。', 'Cannot preview this PDF.')}</p>
{:else if doc}
  <div class="pages">
    <span>{page} / {doc.numPages}</span>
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
  <div class="pdf-scroll" use:preview={doc}>
    <div class="stack" style:width={zoom * 100 + '%'} style:--ratio={ratio}>
      {#each { length: doc.numPages } as _, i}
        <div class="sheet" data-page={i + 1}></div>
      {/each}
    </div>
  </div>
{:else}<p>{t('正在读取…', 'Loading…')}</p>{/if}

<style>
  .pages {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 9px 0 5px;
  }
  .pages span {
    margin-right: 8px;
  }
  .pages,
  p,
  .sheet {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  p {
    margin: 17px 19px;
  }
  button {
    padding: 5px;
  }
  .pdf-scroll {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-gutter: stable;
    padding: 10px 19px 28px;
  }
  .stack {
    margin-inline: auto;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .sheet {
    position: relative;
    width: 100%;
    aspect-ratio: var(--ratio);
    box-shadow: var(--shadow);
    background: white;
    display: grid;
    place-items: center;
  }
  .sheet :global(canvas) {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
</style>
