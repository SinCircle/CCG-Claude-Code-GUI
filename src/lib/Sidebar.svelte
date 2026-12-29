<script lang="ts">
  import type { Snippet } from 'svelte'
  import SearchBox from './settings/SearchBox.svelte'
  import { drawer } from './motion'

  let {
    label,
    searchLabel,
    query = $bindable(''),
    history = false,
    onkeydown,
    submit,
    children,
  }: {
    label: string
    searchLabel: string
    query: string
    history?: boolean
    onkeydown?: (event: KeyboardEvent) => void
    submit?: () => void
    children: Snippet
  } = $props()

  let search: ReturnType<typeof SearchBox>
  export function focusSearch(select = false) {
    return search.focus(select)
  }
  function close(node: HTMLElement) {
    return history ? drawer(node) : { duration: 0 }
  }
</script>

<nav class="sidebar" class:history aria-label={label} out:close|global>
  <div class="searchbox">
    <SearchBox
      bind:this={search}
      label={searchLabel}
      bind:value={query}
      shortcut={history ? 'Ctrl K' : undefined}
      {onkeydown}
      {submit}
    />
  </div>
  {@render children()}
</nav>

<style>
  .sidebar {
    --row-height: 32px;
    display: flex;
    flex-direction: column;
    flex: none;
    min-width: 0;
    min-height: 0;
    background: var(--history-bg);
    border-right: 1px solid var(--line);
    user-select: none;
  }
  .history {
    --history-gutter: 9px;
    container-type: inline-size;
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 2;
    width: var(--history-width);
    transition:
      translate var(--history-motion),
      width var(--history-motion);
  }
  .history:global([inert]) {
    translate: -100% 0;
  }
  @starting-style {
    .history {
      translate: -100% 0;
    }
  }
  .searchbox {
    margin: 4px 12px 12px;
  }
  .searchbox :global(.filter) {
    background: var(--bg);
  }
  .sidebar :global(.items) {
    flex: 1 1 0;
    min-height: 0;
    overflow: hidden auto;
    padding: 0 9px 22px;
    overscroll-behavior: contain;
  }
  /* Keep the right gutter available for the scrollbar without shifting the rows. */
  .sidebar.history :global(.items) {
    padding-inline: var(--history-gutter) 0;
  }
  .history :global(.items > *) {
    max-width: calc(100cqi - 2 * var(--history-gutter));
  }
  .sidebar :global(.sidebar-row) {
    height: var(--row-height);
    width: 100%;
    border-radius: 8px;
    font: var(--ui-font);
  }
  .sidebar :global(.sidebar-row:is(:hover, .pointed)) {
    background: var(--hover);
  }
  .sidebar :global(.sidebar-row:is(.active, [aria-current])) {
    background: color-mix(in srgb, var(--ink) 8%, transparent);
  }
  @media (max-width: 699px) {
    .sidebar:not(.history) .searchbox {
      display: none;
    }
    .sidebar:not(.history) :global(.items) {
      --row-height: 39px;
      padding: 4px 8px;
    }
  }
</style>
