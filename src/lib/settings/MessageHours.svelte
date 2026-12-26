<script lang="ts">
  import { t } from '../session.svelte'
  import SectionBar from './SectionBar.svelte'

  let { hours }: { hours: number[][] } = $props()
  const days = $derived(
    t('周一 周二 周三 周四 周五 周六 周日', 'Mon Tue Wed Thu Fri Sat Sun').split(' '),
  )
  const values = $derived(hours.flat())
  const peak = $derived(Math.max(1, ...values))
  const first = $derived(values.indexOf(peak))
  let hover = $state<number>()
  let focus = $state<number>()
  const slot = $derived(hover ?? focus ?? first)
  const clock = (hour: number) => String(hour).padStart(2, '0') + ':00'
  const label = (i: number) =>
    days[Math.floor(i / 24)] +
    ' ' +
    clock(i % 24) +
    ' · ' +
    values[i].toLocaleString('en-US') +
    t(' 条', values[i] === 1 ? ' message' : ' messages')
  let grid: HTMLDivElement
  function navigate(e: KeyboardEvent, i: number) {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -24, ArrowDown: 24 }
    const shift = step[e.key]
    if (!shift) return
    e.preventDefault()
    hover = undefined
    grid.querySelectorAll('button')[i + shift]?.focus()
  }
</script>

<SectionBar label={t('消息发送时段', 'Messages by hour')}>
  <span class="readout">
    {#if hover === undefined && focus === undefined}{t('高峰 ', 'Peak ')}{/if}{label(slot)}
  </span>
</SectionBar>
<div class="settings-list hours" bind:this={grid}>
  {#each hours as row, day}
    <span class="weekday">{days[day]}</span>
    {#each row as count, hour}
      {@const i = day * 24 + hour}
      <button
        tabindex={(focus ?? first) === i ? 0 : -1}
        aria-label={label(i)}
        class:active={slot === i}
        style:--intensity={Math.sqrt(count / peak)}
        onpointerenter={() => (hover = i)}
        onpointerleave={() => (hover = undefined)}
        onfocus={() => (focus = i)}
        onblur={() => (focus = undefined)}
        onkeydown={(e) => navigate(e, i)}
      ></button>
    {/each}
  {/each}
  {#each [0, 4, 8, 12, 16, 20, 23] as hour}
    <span class="hour" style:grid-column={hour + 2}>{String(hour).padStart(2, '0')}</span>
  {/each}
</div>

<style>
  .hours {
    --row-height: clamp(18px, 3.65cqi, 26px);
    display: grid;
    grid-template-columns: 36px repeat(24, minmax(0, 1fr));
    grid-template-rows: repeat(7, var(--row-height)) auto;
    /* Reserve the seven rows and axis before this section enters the viewport. */
    content-visibility: auto;
    contain-intrinsic-block-size: auto calc(7 * var(--row-height) + 24px);
    padding: 16px var(--inset) 13px;
    align-items: center;
    color: var(--subtle);
    font: var(--meta-font);
    font-variant-numeric: tabular-nums;
  }
  .weekday {
    text-align: left;
  }
  .hour {
    display: flex;
    justify-content: center;
    font-size: 11px;
    margin-top: 6px;
  }
  .readout {
    color: var(--muted);
    font: var(--meta-font);
    text-align: right;
  }
  button {
    height: 100%;
    min-width: 0;
    background: transparent;
  }
  button::before {
    content: '';
    display: block;
    width: 100%;
    height: auto;
    max-width: 14px;
    aspect-ratio: 1;
    border-radius: 50%;
    background: color-mix(in srgb, var(--accent) calc(var(--intensity) * 100%), var(--line));
    transform: scale(calc(0.3 + var(--intensity) * 0.65));
    transition:
      background 0.2s ease,
      transform 0.2s var(--ease-out);
  }
  button.active::before {
    outline: 1px solid var(--ink);
    outline-offset: 2px;
  }
  button:focus-visible {
    outline-offset: -1px;
  }
  @container settings (max-width:440px) {
    .hours {
      grid-template-columns: 30px repeat(24, minmax(0, 1fr));
      padding-block: 10px;
    }
    button::before {
      width: 88%;
    }
    .readout,
    .weekday,
    .hour {
      font-size: 11px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    button::before {
      transition: none;
    }
  }
</style>
