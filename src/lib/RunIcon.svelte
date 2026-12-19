<script lang="ts">
  import {
    Check,
    Circle,
    CirclePause,
    CircleStop,
    History,
    LoaderCircle,
    SkipForward,
    RotateCcw,
  } from 'lucide-svelte'
  let {
    state,
    label,
  }: {
    state: 'running' | 'paused' | 'completed' | 'stopped' | 'history' | 'queued' | 'cached' | 'skipped'
    label: string
  } = $props()
  // All visible indicators share the document clock, including late arrivals
  // and elements just made visible by expanding a phase.
  function align(event: AnimationEvent) {
    for (const animation of (event.target as Element).getAnimations()) {
      if (
        animation instanceof CSSAnimation &&
        animation.animationName === 'spin' &&
        animation.startTime !== 0
      )
        animation.startTime = 0
    }
  }
</script>

<span class="run-icon" role="img" aria-label={label} title={label} onanimationstart={align}>
  {#if state === 'running'}<LoaderCircle class="spin" size={14} />
  {:else if state === 'completed'}<Check size={15} />
  {:else if state === 'paused'}<CirclePause size={14} />
  {:else if state === 'stopped'}<CircleStop size={14} />
  {:else if state === 'cached'}<RotateCcw size={13} />
  {:else if state === 'skipped'}<SkipForward size={13} />
  {:else if state === 'queued'}<Circle size={13} />
  {:else}<History size={14} />{/if}
</span>

<style>
  .run-icon {
    display: inline-grid;
    place-items: center;
    width: 16px;
    height: 20px;
    color: var(--muted);
    flex: none;
  }
</style>
