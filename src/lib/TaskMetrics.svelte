<script module lang="ts">
  import { clock } from './visibleClock'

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
  import StatusMetrics, { separator } from './StatusMetrics.svelte'

  let { task, prefixed = false }: { task?: Sample; prefixed?: boolean } = $props()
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
    {#if prefixed}{@render separator()}{/if}
    <StatusMetrics
      {elapsed}
      tokens={total ? count(Math.round(counter.current)) : ''}
      tokenTitle={total ? total.toLocaleString() + ' tokens' : undefined}
    />
  </span>
{/if}

<style>
  .task-metrics {
    display: inline-flex;
    align-items: baseline;
    flex: none;
    font-size: 12px;
    font-weight: 400;
    color: var(--metrics-color, var(--subtle));
  }
</style>
