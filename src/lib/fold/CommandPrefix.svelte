<script lang="ts">
  import { runLabel } from '../RunIcon.svelte'
  import type { CommandTarget } from '../jobs'
  import type { Lang } from './feed'

  let { command, lang }: { command: CommandTarget; lang: Lang } = $props()
  const started = $derived(command.background ? undefined : command.started)
  let visible = $state(false)

  // Use the task's clock so expanding a group or receiving progress never
  // restarts the delay. No recurring timer is needed once it is visible.
  $effect.pre(() => {
    const delay = started == null ? undefined : started + 3000 - Date.now()
    visible = delay != null && delay <= 0
    if (delay == null || delay <= 0) return
    const timer = window.setTimeout(() => (visible = true), delay)
    return () => clearTimeout(timer)
  })
</script>

{#if visible}
  <span class="command-prefix">{runLabel('running', lang)} ·</span>
{/if}

<style>
  .command-prefix {
    flex: none;
    white-space: nowrap;
  }
</style>
