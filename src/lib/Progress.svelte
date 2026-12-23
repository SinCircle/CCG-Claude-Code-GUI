<script lang="ts">
  import { onMount } from 'svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { count } from './claude'
  import { idleSeconds } from './streamProgress'
  let { standalone = false }: { standalone?: boolean } = $props()
  let now = $state(Date.now())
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
      now = Date.now()
    })
    render()
    return () => {
      cancelAnimationFrame(frame)
      unsubscribe()
    }
  })
  const sample = $derived.by(() => {
    void now
    return app.progress.snapshot()
  })
  const { elapsed: duration, quiet } = $derived(
    app.progress.timing(
      now,
      app.activity === 'compacting' || app.foregroundCommand || !!app.retry || app.stopping,
    ),
  )
  const total = $derived(tokens ? count(tokens) + ' tokens' : '')
  const elapsed = $derived(
    duration >= 1
      ? (duration >= 60 ? Math.floor(duration / 60) + 'm ' : '') + (duration % 60) + 's'
      : '',
  )
  const idle = $derived(
    quiet >= idleSeconds ? t(quiet + ' 秒无新输出', 'No output for ' + quiet + 's') : '',
  )
  const label = $derived([total, elapsed, idle].filter(Boolean).join(' · '))
  onMount(() => {
    const refresh = () => (now = Date.now())
    const timer = window.setInterval(refresh, 500)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  })
</script>

{#if app.busy && !app.approvals.length && sample.started && label}
  <span
    class="progress"
    title={sample.estimated && sample.tokens
      ? label + '\n' + t('输出量为估算值', 'Estimated token count')
      : label}
    aria-live="off"
  >
    {#if !standalone}·{/if}
    {#if total}<span>{total}{elapsed || idle ? ' ·' : ''}</span>{/if}
    {#if elapsed}<span class:optional={!!idle}>{elapsed}{idle ? ' ·' : ''}</span>{/if}
    {#if idle}
      <span class="full">{idle}</span>
      <span class="short">{t(quiet + '秒无输出', quiet + 's idle')}</span>
    {/if}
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
  .short {
    display: none;
  }
  @container (max-width: 590px) {
    .full {
      display: none;
    }
    .short {
      display: inline;
    }
  }
  @container (max-width: 460px) {
    .optional {
      display: none;
    }
  }
</style>
