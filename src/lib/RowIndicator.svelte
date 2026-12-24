<script lang="ts">
  import type { Snippet } from 'svelte'
  import { ChevronRight } from 'lucide-svelte'

  let { children, pinned = false }: { children: Snippet; pinned?: boolean } = $props()
</script>

<!-- Keep the row's identity or status mounted while revealing its action. -->
<span class="row-indicator" class:pinned>
  <span class="rest">{@render children()}</span>
  <span class="arrow" aria-hidden="true"><ChevronRight size={14} /></span>
</span>

<style>
  .row-indicator {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: var(--indicator-width, 16px);
    height: 20px;
  }
  .rest,
  .arrow {
    grid-area: 1 / 1;
    display: inline-flex;
    transition:
      opacity 130ms var(--ease-out),
      transform 160ms var(--ease-out);
  }
  .arrow {
    pointer-events: none;
    opacity: 0;
  }
  :global(button:enabled:is(:hover, :focus-visible)) .rest,
  .pinned .rest {
    pointer-events: none;
    opacity: 0;
  }
  :global(button:enabled:is(:hover, :focus-visible)) .arrow,
  .pinned .arrow {
    opacity: 1;
  }
  :global(button[aria-expanded='true']) .arrow {
    transform: rotate(90deg);
  }
</style>
