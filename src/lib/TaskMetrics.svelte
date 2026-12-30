<script module lang="ts">
  import { readable } from 'svelte/store'

  // Share one clock across visible tasks. A background window catches up on
  // its first visible frame without accumulating a timer per row.
  const clock = readable(Date.now(), (set) => {
    let timer: number | undefined
    const update = () => set(Date.now())
    function sync() {
      clearInterval(timer)
      if (document.hidden) return
      update()
      timer = window.setInterval(update, 1000)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  })

  export type Sample = {
    started?: number
    status?: string
    subtype?: string
    duration_ms?: number
    usage?: { duration_ms?: number; total_tokens?: number }
  }
</script>

<script lang="ts">
  import { count } from './claude'
  import { Tween } from 'svelte/motion'
  import { cubicOut } from 'svelte/easing'
  import { untrack } from 'svelte'
  import { elapsedLabel } from './taskTime'
  import Elapsed from './Elapsed.svelte'

  let { task }: { task?: Sample } = $props()
  const live = $derived(
    task?.subtype !== 'task_notification' &&
      (!task?.status || task.status === 'running' || task.status === 'in_progress'),
  )
  const elapsed = $derived(elapsedLabel(task, live && task?.started ? $clock : undefined))
  const total = $derived(task?.usage?.total_tokens || undefined)
  const counter = new Tween(untrack(() => total ?? 0))
  $effect(() => {
    if (total == null) return
    const animate = live && !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches
    void counter.set(total, { duration: animate ? 230 : 0, easing: cubicOut })
  })
</script>

{#if elapsed || total != null}
  <span class="task-metrics" aria-live="off">
    {#if elapsed}<Elapsed value={elapsed} />{/if}
    {#if elapsed && total != null}<span aria-hidden="true">·</span>{/if}
    {#if total != null}<span title={total.toLocaleString() + ' tokens'}>
        {count(Math.round(counter.current))}<span class="token-unit">&nbsp;tokens</span>
      </span>{/if}
  </span>
{/if}

<style>
  .task-metrics {
    display: inline-flex;
    align-items: baseline;
    flex: none;
    gap: 5px;
    white-space: nowrap;
    font-size: 12px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--metrics-color, var(--subtle));
  }
</style>
