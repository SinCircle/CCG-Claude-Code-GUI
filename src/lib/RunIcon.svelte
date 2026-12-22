<script lang="ts">
  import { Check, Circle, History, LoaderCircle, SkipForward, RotateCcw } from 'lucide-svelte'
  let {
    state,
    label,
  }: {
    state: 'running' | 'paused' | 'completed' | 'stopped' | 'history' | 'queued' | 'cached' | 'skipped'
    label: string
  } = $props()
  // Align before the first paint. animationstart also covers previously hidden
  // icons, changes of state and re-enabling motion while the icon is mounted.
  function align(node: HTMLElement) {
    if (state !== 'running') return
    for (const animation of node.getAnimations({ subtree: true })) {
      if (
        animation instanceof CSSAnimation &&
        animation.animationName === 'spin' &&
        animation.startTime !== 0
      )
        animation.startTime = 0
    }
  }
</script>

{#if state === 'stopped' || state === 'paused'}
  <span class="state">{label}</span>
{:else}
  <span
    class="run-icon"
    role="img"
    aria-label={label}
    title={label}
    use:align
    onanimationstart={(event) => align(event.currentTarget)}
  >
    {#if state === 'running'}<LoaderCircle class="spin" size={14} />
    {:else if state === 'completed'}<Check size={15} />
    {:else if state === 'cached'}<RotateCcw size={13} />
    {:else if state === 'skipped'}<SkipForward size={13} />
    {:else if state === 'queued'}<Circle size={13} />
    {:else}<History size={14} />{/if}
  </span>
{/if}

<style>
  .state {
    color: var(--muted);
    white-space: nowrap;
    font: 400 12px/20px var(--sans);
  }
  .run-icon {
    display: inline-grid;
    place-items: center;
    width: 16px;
    height: 20px;
    color: var(--muted);
    flex: none;
  }
</style>
