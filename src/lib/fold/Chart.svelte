<script lang="ts">
  import { chartLayout, chartScale, type Chart } from './chart'

  let {
    chart,
    zh,
    table,
    full,
    canSwitch = $bindable(false),
  }: {
    chart: Chart
    zh: boolean
    table: boolean
    full: boolean
    canSwitch?: boolean
  } = $props()
  const { type, unit, labels, series } = $derived(chart)
  const valueLabel = $derived(zh ? '数值' : 'Value')
  let viewport = $state(0)
  let scroll = $state(0)
  let wrapHeight = $state(0)
  let plot = $state<HTMLElement>()
  let active = $state<number>()
  const scale = $derived(chartScale(chart))
  const metrics = $derived.by(() => {
    const ctx = plot && document.createElement('canvas').getContext('2d')
    if (ctx && plot) {
      const style = getComputedStyle(plot)
      ctx.font = style.fontSize + ' ' + style.fontFamily
    }
    // The plot uses tabular figures. Canvas defaults to proportional figures
    // and can badly underestimate dates containing several narrow ones.
    const measure = (s: string) =>
      Math.ceil(ctx?.measureText(s.replace(/\d/g, '0')).width ?? s.length * 7)
    return {
      labels: labels.map(measure),
      ticks: Math.max(...scale.ticks.map((t) => measure(short(t)))),
      amount: Math.max(...series[0].values.map((n) => measure(String(n)))),
    }
  })
  const left = $derived(metrics.ticks + 10)
  const bars = $derived(series.filter((s) => (s.mark ?? type) === 'bar'))
  const {
    width,
    step,
    slots,
    angle,
    axisHeight,
    wrapped,
    canSwitch: axisChoice,
  } = $derived(
    chartLayout(
      viewport,
      left,
      metrics.labels,
      !!bars.length,
      full,
      series.length === 1 && bars.length ? metrics.amount : 0,
    ),
  )
  const height = $derived(width < 380 ? 112 : 132)
  $effect(() => {
    canSwitch = type !== 'pie' && axisChoice && viewport > 0
    if (!plot) active = undefined
    if (!plot || width <= viewport) scroll = 0
  })
  $effect(() => {
    if (!plot || !wrapped || !full) return
    // Measure real line breaks (including CJK and emoji), without clamping.
    void slots
    wrapHeight = Math.max(
      0,
      ...Array.from(plot.querySelectorAll('.targets span'), (s) => s.clientHeight),
    )
  })
  const barWidth = $derived(Math.min(52, (step * 0.62) / Math.max(1, bars.length)))
  const amounts = $derived(series.length === 1 && bars.length === 1 && step > metrics.amount + 8)
  const top = $derived(amounts ? 18 : 10)
  const bottom = $derived(amounts && series[0].values.some((n) => n < 0) ? 21 : angle ? 6 : 9)
  const x = (i: number) => slots[i].center
  const y = (v: number) => scale.y(v) * height + top
  const baseline = $derived(Math.min(height + top, Math.max(top, y(0))))
  const values = $derived(series[0].values)
  const total = $derived(values.reduce((sum, n) => sum + n, 0))
  const shares = $derived(values.map((v) => (v / total) * 100))
  const decimal = $derived(shares.some((n) => Math.round(n * 10) % 10 !== 0) ? 1 : 0)
  const color = (i: number) => 'var(--c' + i + ')'
  function short(value: number) {
    return String(value).length <= 7 ? String(value) : value.toExponential(2).replace('e+', 'e')
  }
  function move(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const button = e.currentTarget as HTMLButtonElement
    const next = e.key === 'ArrowLeft' ? button.previousElementSibling : button.nextElementSibling
    if (next instanceof HTMLButtonElement) next.focus()
  }
  const flip = $derived(active !== undefined && x(active) - scroll > (viewport + left) / 2)
</script>

<div class="chart">
  {#if table}
    <div class="data">
      <table aria-label={chart.title || (zh ? '数据表' : 'Data table')}>
        <thead>
          <tr>
            <th>{zh ? '项目' : 'Category'}</th>{#each series as s}<th>{s.name || valueLabel}</th>{/each}
          </tr>
        </thead>
        <tbody>
          {#each labels as label, i}
            <tr>
              <td>{label}</td>{#each series as s}<td>{s.values[i]}</td>{/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else if type === 'pie'}
    <div class="pie">
      <svg width="104" height="104" viewBox="0 0 120 120" aria-hidden="true">
        {#each shares as share, i}
          {@const before = shares.slice(0, i).reduce((a, b) => a + b, 0)}
          {@const gap = share >= 2 && share < 100 ? 0.55 : 0}
          <circle
            cx="60"
            cy="60"
            r="48"
            fill="none"
            stroke={color(i)}
            stroke-width="19"
            pathLength="100"
            transform="rotate(-90 60 60)"
            stroke-dasharray={share - gap + ' 100'}
            stroke-dashoffset={-before - gap / 2}
          />
        {/each}
      </svg>
      <div class="shares">
        {#each labels as label, i}
          <i style:background={color(i)}></i><span>{label}</span><b>{values[i]}</b><span>
            {shares[i].toFixed(decimal)}%
          </span>
        {/each}
      </div>
    </div>
  {:else}
    <div
      class="chart-scroll"
      class:overflowing={width > viewport}
      bind:clientWidth={viewport}
      style:--axis-width={left + 'px'}
      onscroll={(e) => (scroll = e.currentTarget.scrollLeft)}
    >
      <div
        class="plot"
        class:wrapped
        class:full
        class:tilted={angle > 0}
        style:width={width + 'px'}
        style:--angle={-angle + 'deg'}
        style:--axis-height={(wrapped && full ? Math.max(wrapHeight, axisHeight) : axisHeight) + 'px'}
        bind:this={plot}
        role="group"
        aria-label={chart.title || (zh ? '图表' : 'Chart')}
        onpointerleave={() => (active = undefined)}
      >
        <svg class="y-axis" width={left} height={height + top + bottom} aria-hidden="true">
          {#each scale.ticks as tick}
            <text x={left - 10} y={y(tick) + 4} text-anchor="end">{short(tick)}</text>
          {/each}
        </svg>
        <svg width="100%" height={height + top + bottom} aria-hidden="true">
          {#each scale.ticks as tick}
            <line
              x1={left}
              x2={width}
              y1={y(tick)}
              y2={y(tick)}
              stroke="var(--line)"
              stroke-opacity={tick ? 0.68 : 1}
              shape-rendering="crispEdges"
            />
          {/each}
          {#if active !== undefined}
            <line
              class="hover-only"
              x1={x(active)}
              x2={x(active)}
              y1={top}
              y2={height + top}
              stroke="var(--subtle)"
              stroke-dasharray="3 3"
              opacity=".55"
            />
          {/if}
          {#each series as s, j}
            {#if (s.mark ?? type) === 'line'}
              <polyline
                fill="none"
                stroke={color(j)}
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                points={s.values.map((v, i) => x(i) + ',' + y(v)).join(' ')}
              />
            {/if}
            {#each s.values as v, i}
              {#if (s.mark ?? type) === 'bar'}
                <rect
                  x={x(i) + (bars.indexOf(s) - bars.length / 2 + 0.04) * barWidth}
                  y={Math.min(y(v), baseline)}
                  width={barWidth * 0.92}
                  height={Math.abs(y(v) - baseline)}
                  rx={Math.min(3, barWidth / 5)}
                  fill={color(j)}
                  opacity={active === undefined || i === active ? 0.9 : 0.55}
                />
                {#if amounts}
                  <text class="amount" x={x(i)} y={y(v) + (v < 0 ? 15 : -7)} text-anchor="middle">
                    {v}
                  </text>
                {/if}
              {:else if step >= 12 || i === active}
                <circle
                  class:hover-only={step < 12}
                  cx={x(i)}
                  cy={y(v)}
                  r={i === active ? 4.5 : 3.3}
                  stroke="var(--panel)"
                  stroke-width="1.4"
                  fill={color(j)}
                />
              {/if}
            {/each}
          {/each}
        </svg>
        <div class="targets">
          {#each labels as label, i}
            {@const slot = slots[i]}
            <button
              type="button"
              style:left={slot.start + 'px'}
              style:width={slot.end - slot.start + 'px'}
              aria-label={label + ' ' + series.map((s) => s.name + ' ' + s.values[i] + unit).join(', ')}
              tabindex={i === (active ?? 0) ? 0 : -1}
              onpointerenter={() => (active = i)}
              onclick={() => (active = i)}
              onfocus={() => (active = i)}
              onblur={() => (active = undefined)}
              onkeydown={move}
            >
              {#if slot.visible}
                <span
                  class:outside={slot.center < scroll + left || slot.center > scroll + viewport}
                  style:left={slot.labelLeft - slot.start + 'px'}
                  style:width={slot.labelWidth + 'px'}
                >
                  {label}
                </span>
              {/if}
            </button>
          {/each}
        </div>
        {#if active !== undefined}
          <div
            class="readout"
            style:left={flip ? 'auto' : x(active) + 9 + 'px'}
            style:right={flip ? width - x(active) + 9 + 'px' : 'auto'}
          >
            <strong>{labels[active]}</strong>
            {#each series as s, j}
              <div>
                <i style:background={color(j)}></i><span>{s.name}</span><b>{s.values[active]}{unit}</b>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .chart {
    container-type: inline-size;
  }
  .readout div,
  .pie {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  i {
    display: inline-block;
    width: 8px;
    height: 8px;
    flex: none;
    border-radius: 50%;
  }
  .chart-scroll {
    overflow-x: auto;
    overscroll-behavior-x: contain;
    margin-top: 10px;
  }
  .overflowing {
    scroll-snap-type: x proximity;
    scroll-padding-left: var(--axis-width);
  }
  .overflowing .targets button {
    scroll-snap-align: start;
  }
  .plot {
    display: grid;
    user-select: none;
    position: relative;
    padding-bottom: var(--axis-height);
    font: var(--meta-font);
    font-variant-numeric: tabular-nums;
    color: var(--subtle);
  }
  .plot svg {
    grid-area: 1 / 1;
    display: block;
    overflow: visible;
    fill: currentColor;
  }
  .y-axis {
    position: sticky;
    left: 0;
    z-index: 2;
    background: var(--panel);
  }
  .amount {
    fill: var(--ink);
    stroke: var(--panel);
    stroke-width: 4px;
    paint-order: stroke;
    stroke-linejoin: round;
  }
  .targets {
    position: absolute;
    inset: 0 0 0 0;
  }
  .targets button {
    position: absolute;
    inset-block: 0;
    color: inherit;
    cursor: crosshair;
    background: transparent;
  }
  .targets button:focus-visible {
    outline-offset: -2px;
  }
  .targets span {
    position: absolute;
    bottom: 0;
    pointer-events: none;
    text-align: center;
    white-space: nowrap;
    text-overflow: ellipsis;
    overflow: hidden;
  }
  /* Tilted labels extend beyond the hit area of their own column. */
  .targets .outside {
    visibility: hidden;
  }
  .tilted .targets span {
    top: calc(100% - var(--axis-height) - 9px + 9px * cos(var(--angle)));
    bottom: auto;
    transform-origin: right center;
    transform: rotate(var(--angle));
    pointer-events: auto;
    z-index: 1;
  }
  .wrapped .targets span {
    top: calc(100% - var(--axis-height));
    bottom: auto;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    white-space: normal;
    overflow-wrap: anywhere;
    text-wrap: balance;
    line-height: 17px;
  }
  .wrapped.full .targets span {
    display: block;
    white-space: normal;
    -webkit-line-clamp: unset;
    line-clamp: unset;
  }
  .readout {
    position: absolute;
    z-index: 2;
    top: 0;
    width: max-content;
    max-width: min(260px, calc((100cqi - var(--axis-width)) / 2 - 10px));
    max-height: 100%;
    overflow: hidden;
    pointer-events: none;
    box-shadow: var(--menu-shadow);
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--panel);
    color: var(--ink);
    padding: 8px 11px;
  }
  .readout div {
    gap: 6px;
    margin-top: 4px;
    color: var(--muted);
  }
  .readout strong,
  .readout span {
    display: block;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  b,
  .readout strong {
    font-weight: 600;
  }
  .readout div b {
    margin-left: auto;
    padding-left: 4px;
    color: var(--ink);
    white-space: nowrap;
  }
  .pie {
    justify-content: center;
    gap: clamp(20px, 6cqi, 44px);
    margin: 10px auto 2px;
    max-height: 188px;
    overflow: auto;
  }
  .pie svg {
    flex: none;
  }
  .shares {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    gap: 4px 14px;
    align-items: center;
    flex: 1;
    max-width: 280px;
  }
  .shares span:nth-child(4n) {
    font-size: 12px;
    color: var(--muted);
    text-align: right;
  }
  .shares b {
    text-align: right;
  }
  @container (max-width:380px) {
    .pie {
      gap: 12px;
    }
    .pie svg {
      width: 78px;
      height: 78px;
    }
    .shares {
      column-gap: 8px;
      font: var(--meta-font);
    }
  }
  @container (max-width:235px) {
    .pie {
      flex-direction: column;
      justify-content: flex-start;
    }
    .shares {
      width: 100%;
    }
  }
  .data {
    overflow: auto;
    max-height: min(55vh, 252px);
    margin-top: 8px;
  }
  .data table {
    width: 100%;
    display: table;
    margin: 0;
    white-space: nowrap;
    border-spacing: 0;
    font: var(--ui-font);
    font-variant-numeric: tabular-nums;
  }
  .data table :is(th, td) {
    height: 28px;
    padding-block: 3px;
    vertical-align: middle;
  }
  .data tbody tr:last-child td {
    border-bottom: 0;
  }
  .data table :is(th, td):not(:first-child) {
    text-align: right;
  }
  .data table th {
    position: sticky;
    top: 0;
    background: var(--panel);
    color: var(--muted);
    font: var(--meta-font);
  }
</style>
