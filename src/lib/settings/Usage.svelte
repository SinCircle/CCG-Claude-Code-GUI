<script module lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { usageReader, type Usage } from './usage'
  const read = usageReader((days) => invoke<Usage>('claude_usage', { days }))
</script>

<script lang="ts">
  import { untrack, type Snippet } from 'svelte'
  import { ChartNoAxesColumn, ChevronRight } from 'lucide-svelte'
  import PageActions from './PageActions.svelte'
  import SectionBar from './SectionBar.svelte'
  import { t } from '../session.svelte'
  import { modelLabels } from '../claude'
  import { disclose } from '../motion'
  import Segmented from '../Segmented.svelte'
  import MessageHours from './MessageHours.svelte'
  import {
    axisLimit,
    boundaries,
    durationLimit,
    shortNumber,
    summarize,
    usageDuration,
    type Period,
  } from './usage'

  let { heading, active }: { heading: Snippet<[Snippet?]>; active: boolean } = $props()
  const initial = boundaries()
  let data = $state.raw<Usage | undefined>(read.peek(initial))
  let dates = $state.raw<number[]>(initial)
  let period = $state<Period>(30)
  const keys = ['messages', 'sessions', 'tools', 'tokens', 'durationMs'] as const
  type Metric = (typeof keys)[number]
  let metric = $state<Metric>('messages')
  let loading = $state(false)
  let failure = $state(false)
  let index = $state<number>()
  let expanded = $state<string>()
  const refresh = $derived(t('刷新统计', 'Refresh usage'))
  const summary = $derived(data && summarize(data.days, dates, period))
  const names = $derived(modelLabels(new Map(summary?.models.map(({ model }) => [model, model]))))
  const labels = $derived({
    messages: t('发送消息', 'Messages'),
    sessions: t('活跃会话', 'Sessions'),
    tools: t('工具调用', 'Tool calls'),
    tokens: 'Tokens',
    durationMs: t('累计耗时', 'Time spent'),
  })
  const categories = $derived([
    ['input', t('输入', 'Input')],
    ['output', t('输出', 'Output')],
    ['cacheWrite', t('缓存写入', 'Cache writes')],
    ['cacheRead', t('缓存读取', 'Cache reads')],
  ] as const)
  const fmt = $derived(new Intl.DateTimeFormat(t('zh-CN', 'en-US'), { month: 'short', day: 'numeric' }))
  const exact = (n: number) => n.toLocaleString('en-US')
  function valueLabel(key: Metric, value: number, precise = false) {
    if (key === 'durationMs') return usageDuration(value, precise)
    return precise ? exact(value) : shortNumber(value)
  }
  const peak = $derived(Math.max(0, ...(summary?.trend.map((d) => d[metric]) ?? [])))
  const limit = $derived(metric === 'durationMs' ? durationLimit(peak) : axisLimit(peak))
  const point = $derived(index === undefined ? undefined : summary?.trend[index])
  const ticks = $derived(
    period === 7
      ? [0, 1, 2, 3, 4, 5, 6]
      : [0, 1, 2, 3, 4].map((i) => Math.round((i * (period - 1)) / 4)),
  )
  const percent = (ratio: number) =>
    ratio > 0 && ratio < 0.001 ? '<0.1%' : Number((ratio * 100).toFixed(1)) + '%'

  let pending: Promise<Usage> | undefined
  async function load(force = false) {
    const days = boundaries()
    const request = read(days, force)
    if (pending === request && !force) return
    pending = request
    loading = true
    failure = false
    try {
      const next = await request
      if (pending !== request) return
      dates = days
      data = next
    } catch {
      if (pending === request) failure = true
    } finally {
      if (pending === request) loading = false
    }
  }
  $effect(() => {
    if (!active) return
    let timer: number
    const refreshDay = () => {
      void load()
      timer = window.setTimeout(refreshDay, Math.max(1000, boundaries()[90] - Date.now() + 100))
    }
    untrack(refreshDay)
    return () => clearTimeout(timer)
  })
  function move(event: PointerEvent & { currentTarget: HTMLElement }) {
    const rect = event.currentTarget.getBoundingClientRect()
    index = Math.max(
      0,
      Math.min(period - 1, Math.floor(((event.clientX - rect.left) * period) / rect.width)),
    )
  }
  function navigate(event: KeyboardEvent) {
    const previous = index ?? period - 1
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        index = Math.max(0, previous - 1)
        break
      case 'ArrowRight':
      case 'ArrowUp':
        index = Math.min(period - 1, previous + 1)
        break
      case 'Home':
        index = 0
        break
      case 'End':
        index = period - 1
        break
      case 'Escape':
        if (index === undefined) return
        index = undefined
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
  }
</script>

{#snippet controls()}
  <PageActions label={refresh} {loading} refresh={() => void load(true)}>
    <Segmented
      label={t('统计周期', 'Time range')}
      value={period}
      options={([7, 30, 90] as const).map((value) => ({ value, label: value + t(' 天', ' days') }))}
      onchange={(next) => {
        index = undefined
        period = next
      }}
    />
  </PageActions>
{/snippet}

{#snippet breakdown(tokens: ReturnType<typeof summarize>['tokens'])}
  <dl class="breakdown">
    {#each categories as [name, label]}
      <div>
        <dt>{label}</dt>
        <dd title={exact(tokens[name])}>{shortNumber(tokens[name])}</dd>
      </div>
    {/each}
  </dl>
{/snippet}

<div class="usage" hidden={!active} aria-busy={loading}>
  {#if active}{@render heading(controls)}{/if}
  {#if failure}
    <div class="settings-error" role="alert">
      {t('无法读取本机使用记录，请刷新重试。', 'Could not read local activity. Refresh to try again.')}
    </div>
  {/if}
  {#if data?.partial}
    <div class="settings-note partial">
      {t(
        '部分记录过大或无法读取，仅显示已统计的用量。',
        'Some records were too large or unreadable. Totals are partial.',
      )}
    </div>
  {/if}
  {#if !summary && loading}
    <div class="settings-empty">{t('正在汇总本机记录…', 'Reading local activity…')}</div>
  {:else if summary && !summary.active}
    <div class="settings-list settings-empty empty">
      <ChartNoAxesColumn size={24} />
      <span>{t('这段时间暂无本机会话记录', 'No local conversations in this period')}</span>
    </div>
  {:else if summary}
    {@const report = summary}
    {@const cursor = point ?? report.trend[period - 1]}
    <div class="settings-list activity">
      <div class="metrics" role="group" aria-label={t('每日趋势', 'Daily activity')}>
        {#each keys as key}
          <button
            aria-pressed={metric === key}
            onclick={() => {
              metric = key
              index = undefined
            }}
            title={valueLabel(key, report.totals[key], true)}
          >
            <span>{labels[key]}</span>
            <strong>{valueLabel(key, report.totals[key])}</strong>
          </button>
        {/each}
      </div>
      <div class="chart">
        <div class="scale" aria-hidden="true">
          {#each [limit, limit / 2, 0] as value}
            <span>{valueLabel(metric, value)}</span>
          {/each}
        </div>
        <div
          class="plot"
          role="slider"
          tabindex="0"
          aria-label={labels[metric]}
          aria-valuemin={1}
          aria-valuemax={period}
          aria-valuenow={(index ?? period - 1) + 1}
          aria-valuetext={fmt.format(cursor.date) + ' · ' + valueLabel(metric, cursor[metric], true)}
          onpointermove={move}
          onpointerdown={move}
          onpointerleave={() => (index = undefined)}
          onfocus={() => (index ??= period - 1)}
          onblur={() => (index = undefined)}
          onkeydown={navigate}
        >
          {#each report.trend as day, i}
            <div class="day" class:active={index === i} style:--value={day[metric] / limit}>
              <span class:zero={!day[metric]}></span>
            </div>
          {/each}
          {#if point && index !== undefined}
            <div
              class="tip"
              style:left={((index + 0.5) / period) * 100 + '%'}
              style:translate={-((index + 0.5) / period) * 100 + '% 0'}
            >
              {fmt.format(point.date)}<strong>{valueLabel(metric, point[metric], true)}</strong>
            </div>
          {/if}
        </div>
        <div class="ticks" class:week={period === 7} aria-hidden="true">
          {#each ticks as i}
            <span>{fmt.format(report.trend[i].date)}</span>
          {/each}
        </div>
      </div>
      <div class="caption">
        <span>
          {t('活跃 ', 'Active on ')}{report.active}{t(' 天', report.active === 1 ? ' day' : ' days')}
        </span>
        {#if metric === 'durationMs'}
          <span>
            {t(
              '按主会话累计，缺失的耗时按消息时间估算',
              'Per chat · Estimated from timestamps when needed',
            )}
          </span>
        {:else}
          <span>{t('本机 · 所有项目', 'Local · All projects')}</span>
        {/if}
      </div>
    </div>

    {#if report.totals.tokens}
      <SectionBar label={t('模型用量', 'Model usage')} />
      <div class="settings-list models">
        {@render breakdown(report.tokens)}
        {#each report.models as model (model.model)}
          {@const share = model.total / report.totals.tokens}
          {@const name = names.get(model.model) || t('未知模型', 'Unknown model')}
          <div class="model">
            <button
              class="model-line"
              aria-expanded={expanded === model.model}
              onclick={() => (expanded = expanded === model.model ? undefined : model.model)}
            >
              <span class="ellipsis" title={model.model || name}>{name}</span>
              <span class="track" aria-hidden="true"><span style:width={share * 100 + '%'}></span></span>
              <span class="amount" title={exact(model.total) + ' tokens'}>
                {shortNumber(model.total)}
              </span>
              <span class="share">{percent(share)}</span>
              <ChevronRight size={14} />
            </button>
            {#if expanded === model.model}
              <div transition:disclose>{@render breakdown(model)}</div>
            {/if}
          </div>
        {/each}
      </div>
      <p class="source">
        {t(
          'Token 总量包含输入、输出及缓存读写。工具调用与用量包含子代理。',
          'Tokens include input, output and cache reads and writes. Tools and tokens include subagents.',
        )}
      </p>
    {/if}
    {#if report.totals.messages}
      <MessageHours hours={report.hours} />
    {/if}
  {/if}
</div>

<style>
  .usage {
    font-variant-numeric: tabular-nums;
    --clay: color-mix(in srgb, var(--accent) 82%, var(--panel));
  }
  .caption {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .partial {
    margin-bottom: 12px;
  }
  .activity,
  .models {
    padding-inline: var(--inset);
  }
  .breakdown {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .metrics {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    padding-block: 12px 16px;
    gap: 4px;
  }
  .metrics button {
    position: relative;
    display: grid;
    justify-content: stretch;
    text-align: left;
    padding: 9px clamp(4px, 1.3cqi, 11px);
    gap: 5px;
    font-size: 13px;
    color: var(--muted);
    white-space: normal;
  }
  .metrics button[aria-pressed='true'] span {
    color: var(--accent-text);
  }
  .metrics button span:before {
    content: '';
    display: inline-block;
    width: 6px;
    height: 6px;
    margin: 0 6px 2px 0;
    background: var(--accent);
    border-radius: 50%;
    opacity: 0;
    transition: opacity 140ms var(--ease-out);
  }
  .metrics button[aria-pressed='true'] span:before {
    opacity: 1;
  }
  .metrics strong {
    color: var(--ink);
    font-size: clamp(18px, 3.6cqi, 26px);
    line-height: 1.2;
    font-weight: 520;
    letter-spacing: -0.035em;
    padding-left: 12px;
  }
  .chart {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 9px 12px;
    color: var(--subtle);
    font-size: 11px;
    padding: 10px 6px 18px;
  }
  .scale,
  .ticks {
    display: flex;
    justify-content: space-between;
  }
  .scale {
    flex-direction: column;
    align-items: flex-end;
    margin-block: -8px;
    min-width: 16px;
  }
  .ticks {
    grid-column: 2;
  }
  .ticks.week span {
    flex: 1;
    text-align: center;
  }
  .plot {
    position: relative;
    isolation: isolate;
    display: flex;
    align-items: flex-end;
    height: clamp(134px, 26cqi, 188px);
    cursor: crosshair;
    outline-offset: 5px;
    background: linear-gradient(var(--line), var(--line)) bottom / 100% 1px no-repeat;
  }
  .plot::before {
    position: absolute;
    content: '';
    inset: 0 0 50%;
    border-block: 1px dashed var(--line);
    z-index: -1;
  }
  .day {
    height: 100%;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }
  .day span {
    width: 70%;
    max-width: 32px;
    height: max(3px, calc(100% * var(--value)));
    border-radius: 4px 4px 1px 1px;
    background: var(--clay);
    transition:
      height 0.3s var(--ease-out),
      background 0.15s var(--ease-out);
  }
  .day .zero {
    background: var(--line);
    height: 2px;
  }
  .day.active span {
    background: var(--accent-text);
  }
  .plot:has(.active) .day:not(.active) span:not(.zero) {
    background: color-mix(in srgb, var(--clay) 54%, var(--panel));
  }
  .tip {
    position: absolute;
    bottom: calc(100% + 6px);
    display: flex;
    align-items: center;
    gap: 9px;
    border-radius: 8px;
    padding: 5px 9px;
    color: var(--bg);
    background: var(--ink);
    box-shadow: var(--shadow);
    pointer-events: none;
    white-space: nowrap;
    font: var(--meta-font);
  }
  .tip strong {
    font-weight: 600;
  }
  .caption,
  .source,
  .breakdown dt,
  .share {
    font: var(--meta-font);
    color: var(--subtle);
  }
  .caption {
    justify-content: space-between;
    border-top: 1px solid var(--line);
    padding: 12px 2px;
  }
  .breakdown {
    padding: 17px 2px;
    margin: 0;
    gap: 12px;
  }
  .breakdown dd {
    font-size: 17px;
    font-weight: 500;
    margin: 3px 0 0;
    letter-spacing: -0.015em;
  }
  .model {
    border-top: 1px solid var(--line);
  }
  .model-line {
    width: calc(100% + 16px);
    margin: 4px -8px;
    padding: 0 9px;
    min-height: 40px;
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) 65px 55px 14px;
    gap: 10px;
    font: var(--ui-font);
    text-align: left;
    font-variant-numeric: tabular-nums;
  }
  .track,
  .track span {
    display: block;
    height: 5px;
    border-radius: 3px;
    background: var(--hover);
  }
  .track span {
    min-width: 2px;
    background: var(--muted);
    transition: width 0.3s var(--ease-out);
  }
  .model-line[aria-expanded='true'] .track span {
    background: var(--clay);
  }
  .model-line :global(svg) {
    color: var(--subtle);
    transition: transform 0.15s var(--ease-out);
  }
  .model-line[aria-expanded='true'] :global(svg) {
    transform: rotate(90deg);
  }
  .amount,
  .share {
    text-align: right;
  }
  .model .breakdown {
    padding-top: 2px;
  }
  .model dd {
    font-size: 14px;
  }
  .source {
    margin: 12px 2px;
  }
  @container settings (max-width:630px) {
    .ticks.week span {
      flex: none;
    }
    .metrics strong {
      padding-left: 0;
    }
    .metrics button span:before {
      display: none;
    }
    .metrics button[aria-pressed='true'] {
      background: var(--hover);
    }
    .metrics button {
      font-size: 12px;
      text-align: center;
    }
    .model-line {
      grid-template-columns: minmax(0, 1fr) auto 48px 14px;
      gap: 6px;
    }
    .track {
      display: none;
    }
    .breakdown {
      gap: 9px;
    }
    .breakdown dd {
      font-size: 15px;
    }
    .ticks span:nth-child(even) {
      display: none;
    }
  }
  @container settings (max-width:460px) {
    .metrics {
      grid-template-columns: repeat(6, minmax(0, 1fr));
    }
    .metrics button {
      grid-column: span 2;
    }
    .metrics button:nth-child(n + 4) {
      grid-column: span 3;
    }
    .caption {
      flex-wrap: wrap;
    }
  }
  @container settings (max-width:380px) {
    .breakdown {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .chart {
      padding-inline: 0;
    }
    .ticks span:not(:first-child, :last-child) {
      display: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .day span,
    .track span,
    .model-line :global(svg) {
      transition: none;
    }
  }
</style>
