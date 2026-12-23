<script lang="ts">
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { count } from './claude'
  let { standalone = false, waiting = false }: { standalone?: boolean; waiting?: boolean } = $props()
  const clock = $derived(app.progress.clock)
  let tokens = $state(0)
  $effect(() => {
    const counter = app.progress.counter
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
    return app.progress.snapshot()
  })
  const duration = $derived($clock.elapsed)
  const total = $derived(tokens ? count(tokens) + ' tokens' : '')
  const elapsed = $derived(
    duration >= 1
      ? (duration >= 60 ? Math.floor(duration / 60) + 'm ' : '') + (duration % 60) + 's'
      : '',
  )
  const label = $derived([total, elapsed].filter(Boolean).join(' · '))
  const hint = $derived(
    [
      label,
      waiting ? t($clock.quiet + ' 秒无新输出', 'No output for ' + $clock.quiet + 's') : '',
      sample.estimated && sample.tokens ? t('输出量为估算值', 'Estimated token count') : '',
    ]
      .filter(Boolean)
      .join('\n'),
  )
</script>

{#if app.busy && !app.approvals.length && sample.started && label}
  <span class="progress" title={hint} aria-live="off">
    {#if !standalone}·{/if}
    {#if total}<span>{total}{elapsed ? ' ·' : ''}</span>{/if}
    {#if elapsed}<span>{elapsed}</span>{/if}
  </span>
{/if}

<style>
  .progress {
    display: inline-flex;
    gap: 4px;
    flex: none;
    white-space: nowrap;
    font: inherit;
    font-variant-numeric: tabular-nums;
    color: inherit;
  }
</style>
