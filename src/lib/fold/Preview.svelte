<script lang="ts">
  import { CodeXml, FoldHorizontal, Maximize2, Table2, UnfoldHorizontal } from 'lucide-svelte'
  import { onMount, untrack } from 'svelte'
  import Chart from './Chart.svelte'
  import Copy from './Copy.svelte'
  import { copyImage } from '../context-menu'
  import { chartImage } from './renderImage'
  import { mermaidChart, parseChart } from './chart'
  import { diagramTitle, diagramImage, renderDiagram } from './diagram'

  // Markdown creates a fresh instance whenever the fence or language changes.
  let { source, ccg, zh }: { source: string; ccg: boolean; zh: boolean } = $props()
  const chart = untrack(() =>
    ccg && source.trimStart().startsWith('{') ? parseChart(source) : mermaidChart(source, zh),
  )
  const diagram = untrack(() => (chart ? undefined : diagramTitle(source, zh)))
  const names = { pie: ['占比', 'Breakdown'], bar: ['对比', 'Comparison'], line: ['趋势', 'Trend'] }
  const title = $derived(chart ? chart.title || names[chart.type][zh ? 0 : 1] : diagram || '')
  const unit = $derived(chart?.unit || chart?.axis)
  const enlarge = $derived(zh ? '放大查看' : 'Enlarge')
  const table = $derived(zh ? '数据表' : 'Data table')
  const code = $derived(zh ? '源码' : 'Source')
  const back = $derived(zh ? '返回预览' : 'Back to preview')
  let mode = $state<'preview' | 'table' | 'source'>('preview')
  let image = $state('')
  let pending = $state(!!diagram)
  let zoom = $state<HTMLButtonElement>()
  let card = $state<HTMLDivElement>()
  let full = $state(true)
  let canSwitch = $state(false)
  const axisAction = $derived(
    full
      ? zh
        ? '精简横轴标签'
        : 'Show fewer x-axis labels'
      : zh
        ? '完整显示横轴'
        : 'Show all x-axis labels',
  )
  function copyPreview() {
    if (!card) throw new Error('Preview unavailable')
    const diagram = zoom?.querySelector('img')
    return copyImage(diagram ?? chartImage(card))
  }

  onMount(() => {
    if (!diagram) return
    const controller = new AbortController()
    const theme = new MutationObserver(update)
    let svg = ''
    function update() {
      image = diagramImage(svg)
    }
    void renderDiagram(source, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || !result) return
        svg = result
        update()
        theme.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'data-appearance'],
        })
      })
      .catch(() => {}) // Unsupported syntax keeps the original snippet.
      .finally(() => {
        pending = false
      })
    return () => {
      controller.abort()
      theme.disconnect()
    }
  })
</script>

{#if chart || image || pending}
  <div class="preview" class:source={mode === 'source'} bind:this={card}>
    <div class="heading">
      <div class="caption">
        <span>{title}</span>{#if unit}<span class="unit" class:english={!zh}>
            {zh ? '（' + unit + '）' : '(' + unit + ')'}
          </span>{/if}
      </div>
      {#if mode === 'preview' && chart?.series[0].name}
        <div class="legend">
          {#each chart.series as s, j}
            {@const line = (s.mark ?? chart.type) === 'line'}
            <span>
              <i class:line style:color={'var(--c' + j + ')'}>
                {#if line}<b></b>{/if}
              </i>{s.name}
            </span>
          {/each}
        </div>
      {/if}
      <div class="controls">
        {#if mode === 'preview' && chart && canSwitch}
          <button
            type="button"
            class="axis-toggle"
            title={axisAction}
            aria-label={axisAction}
            onclick={() => (full = !full)}
          >
            {#if full}<FoldHorizontal size={16} />{:else}<UnfoldHorizontal size={16} />{/if}
          </button>
        {/if}
        {#if !chart && mode !== 'source' && image}
          <button type="button" title={enlarge} aria-label={enlarge} onclick={() => zoom?.click()}>
            <Maximize2 size={16} />
          </button>
        {/if}
        {#if mode === 'preview' && (chart || image)}
          <Copy lang={zh ? 'zh' : 'en'} image={copyPreview} />
        {/if}
        {#if chart}
          <button
            type="button"
            aria-pressed={mode === 'table'}
            title={mode === 'table' ? back : table}
            aria-label={table}
            onclick={() => (mode = mode === 'table' ? 'preview' : 'table')}
          >
            <Table2 size={16} />
          </button>
        {/if}
        <button
          type="button"
          aria-pressed={mode === 'source'}
          title={mode === 'source' ? back : code}
          aria-label={code}
          onclick={() => (mode = mode === 'source' ? 'preview' : 'source')}
        >
          <CodeXml size={17} />
        </button>
      </div>
    </div>
    {#if mode !== 'source'}
      {#if chart}
        <Chart {chart} {zh} {full} bind:canSwitch table={mode === 'table'} />
      {:else if image}
        <button
          type="button"
          bind:this={zoom}
          class="diagram"
          data-zoomable
          aria-label={enlarge + ' · ' + title}
        >
          <img src={image} alt={title} onerror={() => (image = '')} />
        </button>
      {/if}
    {/if}
  </div>
{/if}

<style>
  .preview {
    --inset: 16px;
    container-type: inline-size;
    --c0: var(--accent);
    --c1: light-dark(#207d79, #6ac2b9);
    --c2: light-dark(#6373b6, #a5b2ed);
    --c3: light-dark(#ae8028, #dec07c);
    --c4: light-dark(#a45f86, #df9bc0);
    --c5: light-dark(#708a4b, #aed191);
    --c6: light-dark(#66869d, #91b4cc);
    --c7: light-dark(#867562, #c1b7a6);
    font: var(--ui-font);
    font-variant-numeric: tabular-nums;
    background: var(--panel);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 10px var(--inset) 12px;
    overflow-wrap: anywhere;
  }
  .preview.source {
    border-radius: 12px 12px 0 0;
    padding-bottom: 10px;
  }
  .legend,
  .legend span,
  .heading,
  .controls {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .heading {
    position: relative;
    --controls: 58px;
    padding-right: var(--controls);
    min-height: 24px;
    flex-wrap: wrap;
    gap: 4px 16px;
  }
  .heading:has(:global([data-copy-image])) {
    --controls: 87px;
  }
  .heading:has(.axis-toggle) {
    --controls: 116px;
  }
  .caption {
    display: flex;
    align-items: center;
    min-width: 0;
    font: var(--heading-weight) 14px/24px var(--sans);
    color: var(--ink);
  }
  .unit {
    color: var(--muted);
    font: var(--meta-font);
    flex: none;
    max-width: 50%;
  }
  .unit.english {
    margin-left: 5px;
  }
  .legend {
    flex-wrap: wrap;
    gap: 4px 16px;
    color: var(--muted);
    font: var(--meta-font);
  }
  .legend span {
    gap: 6px;
    line-height: 20px;
    min-width: 0;
  }
  .legend i {
    width: 8px;
    height: 8px;
    flex: none;
    border-radius: 2px;
    background: currentColor;
  }
  .legend .line {
    display: grid;
    place-content: center;
    width: 16px;
    height: 2px;
  }
  .line b {
    width: 6px;
    height: 6px;
    background: currentColor;
    border-radius: 50%;
  }
  @container (max-width:360px) {
    .legend {
      flex-basis: calc(100% + var(--controls));
      margin-right: calc(-1 * var(--controls));
    }
  }
  @container (max-width:260px) {
    .heading {
      padding-right: 0;
      padding-top: 26px;
    }
    .legend {
      flex-basis: 100%;
      margin-right: 0;
    }
  }
  .controls {
    position: absolute;
    right: -5px;
    top: 0;
    gap: 3px;
    user-select: none;
  }
  .controls button,
  .controls :global([data-copy-image]) {
    color: var(--subtle);
    height: 24px;
    width: 26px;
    border-radius: 6px;
  }
  .controls button:hover,
  .controls [aria-pressed='true'] {
    color: var(--ink);
    background: var(--hover);
  }
  .diagram {
    cursor: zoom-in;
    display: flex;
    width: 100%;
    background: transparent;
    margin: 6px 0 0;
  }
  .diagram img {
    display: block;
    max-width: 100%;
    max-height: 188px;
    object-fit: contain;
  }
</style>
