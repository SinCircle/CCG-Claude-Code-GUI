<script module lang="ts">
  export { separator }
</script>

<script lang="ts">
  import Elapsed from './Elapsed.svelte'

  let {
    tokens,
    elapsed,
    tokenTitle,
    trailing = false,
  }: {
    tokens: string
    elapsed: string
    tokenTitle?: string
    trailing?: boolean
  } = $props()
</script>

{#snippet separator()}
  <span class="status-dot" aria-hidden="true">{' · '}</span>
{/snippet}

<span class="metrics">
  {#if tokens}
    <span class="token-count" title={tokenTitle}>
      <span>{tokens}<span class="token-unit">{' tokens'}</span></span>
      {#if elapsed}{@render separator()}{/if}
    </span>
  {/if}
  {#if elapsed}<Elapsed value={elapsed} />{/if}
  {#if trailing}{@render separator()}{/if}
</span>

<style>
  .metrics,
  .token-count {
    display: inline-flex;
    align-items: baseline;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  /* Each separator owns both spaces, including the one after a tool timer. */
  .status-dot {
    display: inline-block;
    flex: none;
    width: 1em;
    text-align: center;
    white-space: pre;
    font-weight: 400;
  }
  .token-count {
    --share: var(--count-share, 1);
  }
  .token-unit {
    --share: var(--unit-share, 1);
    display: inline-block;
    white-space: pre;
  }
  .token-count,
  .token-unit {
    flex: none;
    overflow: clip;
    width: calc-size(max-content, size * var(--share));
    opacity: var(--share);
  }
</style>
