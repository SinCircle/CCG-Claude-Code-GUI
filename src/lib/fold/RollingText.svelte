<script lang="ts">
  import type { Snippet } from 'svelte'
  import { toolMotion } from './toolMotion.svelte'

  let {
    label,
    lang,
    id,
    children,
  }: {
    label: string
    lang: string
    id?: string | number
    children?: Snippet
  } = $props()
</script>

<span
  class="roll-window"
  class:empty={!label}
  use:toolMotion={() => (id === undefined ? undefined : { id, label, lang })}
>
  <span class="roll-in">
    {#if children}
      {@render children()}
    {:else}
      <span class="label ellipsis">{label}</span>
    {/if}
  </span>
</span>

<style>
  .roll-window {
    display: block;
    position: relative;
    min-width: 0;
    height: var(--roll-height, 22px);
    overflow: hidden;
    white-space: nowrap;
  }
  .roll-window.empty {
    margin-inline-end: var(--roll-empty-margin, -7px);
  }
  .roll-in,
  .roll-in > .ellipsis {
    display: block;
  }
  .roll-in,
  .roll-window :global(.roll-out) {
    height: 100%;
    line-height: var(--roll-height, 22px);
  }
  .roll-window :global(.roll-out) {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
  }
  .roll-window :global(.roll-out)::before {
    content: attr(data-label);
  }
  .roll-window:has(:global(.roll-out)) {
    --roll-fade: linear-gradient(to bottom, transparent, #000 23%, #000 77%, transparent);
    mask-image: var(--roll-fade);
  }
  .roll-window:global(.resizing) {
    mask-image:
      var(--roll-fade, linear-gradient(#000, #000)), linear-gradient(to left, transparent, #000 10px);
    mask-composite: intersect;
    mask-repeat: no-repeat;
  }
  .roll-window:global(.resizing) :global(.ellipsis) {
    text-overflow: clip;
  }
</style>
