<script lang="ts">
  import type { Snippet } from 'svelte'
  let {
    label,
    context = '',
    title = '',
    children,
  }: {
    label: string
    context?: string
    title?: string
    children?: Snippet
  } = $props()
</script>

<div class="settings-toolbar section-bar">
  <h2 title={title || undefined}>
    {label}{#if context}<span class="settings-context"> · {context}</span>{/if}
  </h2>
  {@render children?.()}
</div>

<style>
  h2 {
    min-width: 0;
  }
  .section-bar :global(.filter) {
    flex: 0 1 min(240px, 52%);
  }
</style>
