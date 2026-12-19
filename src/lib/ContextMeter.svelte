<script lang="ts">
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  let { hideTip = false }: { hideTip?: boolean } = $props()
  const ctx = $derived(app.modelWindow)
  const compact = (n: number) =>
    new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
      .format(n)
      .replace('K', 'k')
  const percent = $derived(
    ctx.percent == null ? '' : (ctx.used && ctx.percent === 0 ? '<1' : String(ctx.percent)) + '%',
  )
  const label = $derived(t('上下文窗口', 'Context window'))
  const left = $derived(ctx.used && ctx.percent === 0 ? '>99' : ctx.left)
</script>

<div class="gauge">
  <button
    class="tokens"
    aria-label={label + ' ' + percent}
    aria-describedby="context-tip"
    onclick={() => app.show('context')}
  >
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke-width="2" aria-hidden="true">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" opacity="0.19" />
      {#if ctx.ratio}
        <circle
          cx="8"
          cy="8"
          r="5.6"
          stroke="currentColor"
          pathLength="100"
          stroke-dasharray={Math.min(ctx.ratio * 100, 100) + ' 100'}
          stroke-linecap="round"
          transform="rotate(-90 8 8)"
          class:warning={ctx.ratio >= 0.85}
        />
      {/if}
    </svg>
  </button>
  <div class="tip" hidden={hideTip || !!app.panel} role="tooltip" id="context-tip">
    <span>{label}{ctx.estimated ? t(' · 估算', ' · estimated') : ''}</span>
    {#if ctx.percent != null}
      <b>
        {t('已用 ' + percent + '（剩余 ' + left + '%）', percent + ' used (' + left + '% left)')}
      </b>
    {/if}
    {#if ctx.used !== null}
      <b>{compact(ctx.used)}{ctx.max ? ' / ' + compact(ctx.max) : ''} tokens</b>
    {:else}
      <b>
        {app.status === 'starting'
          ? t('正在读取…', 'Loading…')
          : t('点击查看占用', 'Click to view usage')}
      </b>
    {/if}
  </div>
</div>

<style>
  .gauge {
    position: relative;
    flex: none;
  }
  button {
    color: var(--muted);
    display: flex;
    width: 26px;
    height: 29px;
  }
  .warning {
    color: var(--accent);
  }
  .tip {
    pointer-events: none;
    position: absolute;
    z-index: 4;
    bottom: calc(100% + 5px);
    left: 50%;
    transform: translateX(-50%) translateY(3px);
    padding: 8px 17px 9px;
    border-radius: 14px;
    background: var(--ink);
    color: var(--bg);
    white-space: nowrap;
    box-shadow: 0 5px 24px #16120f25;
    text-align: center;
    opacity: 0;
    visibility: hidden;
    transition:
      opacity 0.13s,
      transform 0.13s,
      visibility 0.13s;
    font: 13px/1.55 var(--sans);
    font-variant-numeric: tabular-nums;
  }
  .tip b {
    font-weight: 500;
    display: block;
  }
  .tip span {
    opacity: 0.66;
  }
  button:is(:hover, :focus-visible) + .tip {
    opacity: 1;
    visibility: visible;
    transform: translateX(-50%);
    transition-delay: 0.16s;
  }
</style>
