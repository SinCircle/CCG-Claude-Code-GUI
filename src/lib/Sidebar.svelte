<script module lang="ts">
  import { historySize } from './historyPreferences'
  import { historyIsDrawer, t } from './session.svelte'

  // Keep the divider independent of either sidebar's mount lifetime. Search
  // temporarily uses its own width without changing the settings boundary.
  const normalKey = 'cf:historyWidth'
  const searchKey = 'cf:historySearchWidth'
  let normalWidth = $state(Number(localStorage.getItem(normalKey)) || 0)
  let searchWidth = $state(Number(localStorage.getItem(searchKey)) || 0)

  export function sidebarSize(viewport: number, wide: boolean) {
    return historySize(viewport, historyIsDrawer(viewport), normalWidth, wide, searchWidth)
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte'
  import SearchBox from './settings/SearchBox.svelte'
  import { drawer } from './motion'

  let {
    label,
    searchLabel,
    query = $bindable(''),
    history = false,
    wide = false,
    onkeydown,
    submit,
    children,
  }: {
    label: string
    searchLabel: string
    query: string
    history?: boolean
    wide?: boolean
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
  let drag = $state.raw<{ id: number; x: number; width: number }>()
  function resize(value: number) {
    const { min, max } = sidebarSize(window.innerWidth, wide)
    const width = Math.round(Math.min(max, Math.max(min, value)))
    if (wide) searchWidth = width
    else normalWidth = width
  }
  function saveWidth() {
    drag = undefined
    const key = wide ? searchKey : normalKey
    const width = wide ? searchWidth : normalWidth
    if (width) localStorage.setItem(key, String(width))
    else localStorage.removeItem(key)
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
  <button
    class="sidebar-resize"
    class:dragging={!!drag}
    aria-label={history
      ? t('调整历史栏宽度', 'Resize history sidebar')
      : t('调整设置侧栏宽度', 'Resize settings sidebar')}
    title={t('拖动调整宽度，双击还原', 'Drag to resize, double-click to reset')}
    onpointerdown={(e) => {
      if (e.button !== 0 || drag) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      drag = { id: e.pointerId, x: e.clientX, width: e.currentTarget.parentElement!.offsetWidth }
    }}
    onpointermove={(e) => {
      if (drag?.id === e.pointerId) resize(drag.width + e.clientX - drag.x)
    }}
    onlostpointercapture={(e) => {
      if (drag?.id === e.pointerId) saveWidth()
    }}
    ondblclick={() => {
      if (wide) searchWidth = 0
      else normalWidth = 0
      saveWidth()
    }}
    onkeydown={(e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      resize(sidebarSize(window.innerWidth, wide).width + (e.key === 'ArrowRight' ? 24 : -24))
      saveWidth()
    }}
  ></button>
  {@render children()}
</nav>

<style>
  .sidebar {
    position: relative;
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
  .sidebar-resize {
    position: absolute;
    z-index: 3;
    inset: 0 -5px 0 auto;
    width: 7px;
    touch-action: none;
    cursor: col-resize;
    border-radius: 0;
    background: transparent;
  }
  .sidebar-resize:is(:hover, :focus-visible, .dragging)::after {
    content: '';
    width: 2px;
    height: 100%;
    background: var(--subtle);
    opacity: 0.45;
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
    .sidebar:not(.history) .sidebar-resize,
    .sidebar:not(.history) .searchbox {
      display: none;
    }
    .sidebar:not(.history) :global(.items) {
      --row-height: 39px;
      padding: 4px 8px;
    }
  }
</style>
