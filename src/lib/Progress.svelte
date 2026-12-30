<script lang="ts">
  import { ui, t } from './session.svelte'
  import Elapsed from './Elapsed.svelte'
  import StatusMetrics, { separator } from './StatusMetrics.svelte'
  import { elapsedSeconds } from './taskTime'
  import type { StreamProgress } from './streamProgress'
  import { count } from './claude'

  const app = $derived(ui.app)
  let {
    standalone = false,
    waiting = false,
    compacting = false,
    groupStarted,
    agentProgress,
  }: {
    standalone?: boolean
    waiting?: boolean
    compacting?: boolean
    groupStarted?: number
    agentProgress?: StreamProgress
  } = $props()
  const source = $derived(agentProgress ?? app.progress)
  const clock = $derived(source.clock)
  let tokens = $state(0)
  $effect(() => {
    if (agentProgress) return
    const counter = compacting ? source.compactCounter : source.counter
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    function render() {
      frame = 0
      const current = counter.sample(performance.now(), reduced.matches)
      tokens = current.value
      if (current.moving) frame = requestAnimationFrame(render)
    }
    const unsubscribe = counter.subscribe((reset) => {
      // A queued turn can start in the middle of the previous count animation.
      if (reset) {
        cancelAnimationFrame(frame)
        frame = 0
        tokens = 0
      } else if (frame) return
      else frame = requestAnimationFrame(render)
    })
    render()
    return () => {
      cancelAnimationFrame(frame)
      unsubscribe()
    }
  })
  const sample = $derived.by(() => {
    void $clock
    return source.snapshot()
  })
  const duration = $derived(
    groupStarted == null
      ? $clock.elapsed
      : Math.floor(($clock.now - Math.max(groupStarted, sample.started)) / 1000),
  )
  const total = $derived(tokens ? count(tokens) : '')
  const elapsed = $derived(duration >= 1 ? elapsedSeconds(duration) : '')
  const label = $derived([total && total + ' tokens', elapsed].filter(Boolean).join(' · '))
  const hint = $derived(
    [
      label,
      waiting ? t($clock.quiet + ' 秒无新输出', 'No output for ' + $clock.quiet + 's') : '',
      (compacting ? tokens : sample.estimated && sample.tokens)
        ? t('输出量为估算值', 'Estimated token count')
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  )
</script>

{#if (agentProgress || (app.busy && !app.approvals.length)) && sample.started && label}
  <span class="progress" class:waiting title={hint} aria-live="off">
    {#if !standalone}{@render separator()}{/if}
    {#if !agentProgress && !(standalone && waiting)}
      <StatusMetrics tokens={total} {elapsed} trailing={waiting} />
    {/if}
    {#if waiting}
      <span class="response-wait">
        {t('等待回复', 'Waiting for a response')}{@render separator()}<Elapsed
          value={$clock.quiet + 's'}
        />
      </span>
    {/if}
  </span>
{/if}

<style>
  .progress {
    display: inline-flex;
    align-items: baseline;
    flex: none;
    white-space: nowrap;
    font: inherit;
    font-variant-numeric: tabular-nums;
    color: inherit;
  }
  @container (max-width: 540px) {
    .waiting :global(.metrics) {
      display: none;
    }
  }
</style>
