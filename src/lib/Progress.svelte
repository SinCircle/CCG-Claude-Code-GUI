<script lang="ts">
  import { onMount } from 'svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { count } from './claude'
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
    const unsubscribe = counter.subscribe(() => {
      if (!frame) frame = requestAnimationFrame(render)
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
  const duration = $derived(Math.max(0, Math.floor((now - sample.started) / 1000)))
  // Compaction and foreground commands can legitimately produce no stream
  // frames until they return. Detached work does not block the next reply.
  const quiet = $derived(
    app.activity === 'compacting' || app.runningCommands.some((command) => !command.background)
      ? 0
      : app.progress.quietSeconds(now),
  )
  const total = $derived(tokens ? count(tokens) + ' tokens' : '')
  const elapsed = $derived(
    duration >= 1 && !(quiet >= 10 && quiet === duration)
      ? (duration >= 60 ? Math.floor(duration / 60) + 'm ' : '') + (duration % 60) + 's'
      : '',
  )
  const idle = $derived(quiet >= 10 ? t(quiet + ' 秒无新输出', 'No output for ' + quiet + 's') : '')
  const label = $derived([total, elapsed, idle].filter(Boolean).join(' · '))
  onMount(() => {
    const timer = window.setInterval(() => {
      now = Date.now()
    }, 500)
    return () => clearInterval(timer)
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
    {#if total}<span>{standalone ? '' : '· '}{total}</span>{/if}
    {#if elapsed}<span class:optional={!!idle}>{standalone && !total ? '' : '· '}{elapsed}</span>{/if}
    {#if idle}
      <span class="full">{standalone && !total && !elapsed ? '' : '· '}{idle}</span>
      <span class="short">
        {standalone && !total && !elapsed ? '' : '· '}{t(quiet + '秒无输出', quiet + 's idle')}
      </span>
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
