<script lang="ts">
  import { ChevronRight } from 'lucide-svelte'

  let {
    title,
    count,
    section,
    separated = false,
    expanded,
    ontoggle,
  }: {
    title: string
    count: number | string
    section?: string
    separated?: boolean
    expanded?: boolean
    ontoggle?: () => void
  } = $props()
</script>

{#snippet label()}
  <span class="ellipsis">{title}</span>
  <span class="count">{count}</span>
{/snippet}

<h4 class:separated class:divided={separated && !!ontoggle} data-section={section}>
  {#if ontoggle}
    <button type="button" class="heading side-row" aria-expanded={expanded} onclick={ontoggle}>
      <span class="side-chevron"><ChevronRight size={14} /></span>
      {@render label()}
    </button>
  {:else}
    <span class="heading">{@render label()}</span>
  {/if}
</h4>

<style>
  /* Section spacing and its rule stay outside the hover and focus target. */
  h4 {
    margin: 0 0 4px;
    font-size: 12px;
    line-height: 20px;
    font-weight: var(--heading-weight);
    color: var(--muted);
    transition:
      margin-block-start 185ms var(--ease-out),
      padding-block-start 185ms var(--ease-out),
      box-shadow 150ms var(--ease-out);
  }
  .separated {
    margin-block-start: 16px;
  }
  .divided {
    padding-block-start: 9px;
    box-shadow: inset 0 1px var(--line);
  }
  .heading {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    width: 100%;
    gap: 8px;
    padding: 4px 8px;
    border-radius: 7px;
    white-space: nowrap;
  }
  .count {
    flex: none;
    margin-inline-start: auto;
    min-width: 16px;
    text-align: center;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
</style>
