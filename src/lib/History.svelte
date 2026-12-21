<script lang="ts">
  import { tick, onMount } from 'svelte'
  import {
    Search,
    CircleAlert,
    ChevronRight,
    Folder,
    Pencil,
    Pin,
    PinOff,
    SquarePen,
    RotateCw,
    X,
    ArrowLeft,
  } from 'lucide-svelte'
  import RunIcon from './RunIcon.svelte'
  import { disclose, drawer } from './motion'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { historyRows, historyPage } from './historyRows'
  import { basename, search, type Session } from './claude'
  import {
    canPin,
    historyView,
    pinGroup,
    pinnedSessions,
    rememberHistory,
    setPinned,
    type HistoryMode,
  } from './historyPreferences'
  const labels = $derived({
    review: t('待确认', 'Review'),
    draft: t('草稿', 'Draft'),
    done: t('已完成，未读', 'Completed, unread'),
    check: t('需要操作', 'Needs attention'),
  })
  const initial = historyView()
  let mode = $state<HistoryMode>(initial.mode)
  let query = $state('')
  let closed = $state.raw(initial.collapsed)
  let searchClosed = $state.raw(new Set<string>())
  const collapsed = $derived(query.trim() ? searchClosed : closed)
  let limits = $state<Record<string, number>>({})
  let searchLimits = $state<Record<string, number>>({})
  const expandedRows = $derived(query.trim() ? searchLimits : limits)
  let cursor = $state('')
  let list: HTMLElement
  let input: HTMLInputElement
  export function focusSearch(select = false) {
    input.focus({ preventScroll: true })
    if (select) input.select()
  }
  const items = $derived(query.trim() ? search(app.sessions, query) : app.sessions)
  let now = $state(Date.now())
  onMount(() => {
    const timer = setInterval(() => {
      now = Date.now()
    }, 60000)
    return () => clearInterval(timer)
  })
  function keep(id: string) {
    return app.isCurrent(id) || !!app.sessionState(id)
  }
  function signals(rows: Session[]) {
    const states = rows.map((s) => app.sessionState(s.id))
    const attention = states.includes('review') || states.includes('check')
    const running = states.includes('running')
    const unread = attention || states.includes('done')
    return { attention, running, unread, count: Number(running) + Number(unread) }
  }
  const dates = $derived(historyRows(items, now, keep, !!query.trim(), pinnedSessions))
  const pinsOpen = $derived(!collapsed.has(pinGroup))
  const recentPage = $derived(
    historyPage(dates.all.recent, dates.all.older, 50, (s) => keep(s.id), expandedRows.recents || 0),
  )
  const recents = $derived([...recentPage.visible, ...recentPage.extra])
  const projects = $derived(
    historyPage(
      dates.recent,
      dates.older,
      30,
      (g) => g.recent.some((row) => keep(row.id)),
      expandedRows.projects || 0,
    ),
  )
  function resetList() {
    cursor = ''
    list.scrollTop = 0
  }
  function filter(value: string) {
    query = value
    searchClosed = new Set()
    searchLimits = {}
    resetList()
  }
  function clearSearch() {
    filter('')
    focusSearch()
  }
  function changeMode(next: HistoryMode) {
    if (mode === next) return
    mode = next
    resetList()
    rememberHistory(mode, closed)
  }
  function toggleProject(key: string) {
    const next = new Set(collapsed)
    if (!next.delete(key)) next.add(key)
    cursor = ''
    if (query.trim()) searchClosed = next
    else {
      closed = next
      rememberHistory(mode, closed)
    }
  }
  function folderRows(group: (typeof dates.recent)[number]) {
    const { key, recent, older: past } = group
    const oldKey = 'old/' + key
    // An old-only project has already been revealed by the projects disclosure.
    const page = historyPage(
      recent.length ? recent : past,
      recent.length ? past : [],
      query.trim() ? 30 : 6,
      (s) => keep(s.id),
      expandedRows[oldKey] || 0,
    )
    return { key, cwd: group.cwd, oldKey, ...page }
  }
  const shown = $derived([...projects.visible, ...projects.extra].map(folderRows))
  function step(key: string) {
    return key === 'recents' ? 50 : 30
  }
  function reveal(key: string) {
    expandedRows[key] = expandedRows[key] ? 0 : step(key)
    cursor = ''
  }
  // Long lists grow as they are approached, without a second "Show more" row.
  function loadMore(node: HTMLElement, key: string) {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && node.isConnected && expandedRows[key]) {
          observer.disconnect()
          expandedRows[key] += step(key)
        }
      },
      { root: list, rootMargin: '240px 0px' },
    )
    observer.observe(node)
    return { destroy: () => observer.disconnect() }
  }
  function stamp(ts: number) {
    const mins = Math.floor((now - ts) / 60000)
    if (mins < 1) return t('刚刚', 'now')
    if (mins < 60) return mins + t('分', 'm')
    if (mins < 1440) return Math.floor(mins / 60) + t('时', 'h')
    if (mins < 10080) return Math.floor(mins / 1440) + t('天', 'd')
    const d = new Date(ts)
    return d.getFullYear() === new Date().getFullYear()
      ? d.getMonth() + 1 + '/' + d.getDate()
      : d.getFullYear() + '/' + (d.getMonth() + 1)
  }
  async function choose(s: Session) {
    await app.choose(s)
    cursor = ''
    await tick()
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({ preventScroll: true })
  }
  function keys(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && query) {
      e.preventDefault()
      clearSearch()
      return
    }
    const regular =
      mode === 'recents'
        ? recents
        : shown.flatMap((g) => (collapsed.has(g.key) ? [] : [...g.visible, ...g.extra]))
    const rows = pinsOpen ? [...dates.pinned, ...regular] : regular
    if (!rows.length) return
    const i = rows.findIndex((s) => s.id === cursor)
    if (e.key === 'Enter') {
      e.preventDefault()
      void choose(rows[Math.max(0, i)])
      return
    }
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    const j = e.key === 'ArrowUp' ? (i < 1 ? rows.length - 1 : i - 1) : (i + 1) % rows.length
    cursor = rows[j].id
    void tick().then(() => list?.querySelector('.pointed')?.scrollIntoView({ block: 'nearest' }))
  }
</script>

{#snippet spinner(label: string)}
  <span class="state running">
    <RunIcon state="running" {label} />
  </span>
{/snippet}

{#snippet session(s: Session, pinned = false)}
  {@const state = app.sessionState(s.id)}
  <div class="session" class:active={app.isCurrent(s.id)} class:pointed={s.id === cursor}>
    <button
      class="main"
      data-session-id={s.id}
      aria-current={app.isCurrent(s.id) ? 'page' : undefined}
      title={s.title + '\n' + s.cwd}
      onclick={() => choose(s)}
    >
      <span class="ellipsis">{s.title || t('未命名会话', 'Untitled')}</span>
      {#if state === 'running'}
        {@render spinner(t('会话运行中', 'Session running'))}
      {:else if state}
        <span
          class="state {state}"
          class:attention={state === 'review' || state === 'check'}
          role="img"
          aria-label={labels[state]}
          title={labels[state]}
        >
          {#if state === 'done'}<span class="unread-dot"></span>
          {:else if state === 'draft'}<Pencil size={13} />
          {:else}<CircleAlert size={15} />{/if}
        </span>
      {:else}
        <time>{stamp(s.updated)}</time>
      {/if}
    </button>
    {#if canPin(s.id)}
      {@const label = pinned ? t('取消置顶', 'Unpin chat') : t('置顶', 'Pin chat')}
      <button
        class="pin-chat"
        title={label}
        aria-label={label}
        onclick={async (event) => {
          setPinned(s.id, !pinned)
          if (event.detail) return
          await tick()
          const next = list.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(s.id)}"]`)
          const focus = next ?? list.querySelector<HTMLElement>('.pinned-heading, .main')
          focus?.focus()
        }}
      >
        {#if pinned}<PinOff size={14} />{:else}<Pin size={14} />{/if}
      </button>
    {/if}
  </div>
{/snippet}

{#snippet remaining(key: string, count: number, loaded: number)}
  {#if loaded && loaded < count}
    {#key loaded}<div class="load-more" aria-hidden="true" use:loadMore={key}></div>{/key}
  {/if}
  <button
    class="more"
    class:overall={key === 'projects'}
    data-older={key}
    aria-expanded={!!expandedRows[key]}
    onclick={async (event) => {
      const button = event.currentTarget
      reveal(key)
      if (!expandedRows[key]) {
        await tick()
        button.scrollIntoView({ block: 'nearest' })
      }
    }}
  >
    {#if key === 'projects'}
      {expandedRows[key] ? t('收起项目', 'Show fewer projects') : t('更多项目', 'Show more projects')}
    {:else}
      {expandedRows[key] ? t('收起', 'Show less') : t('显示更多', 'Show more')}
    {/if}
  </button>
{/snippet}
{#snippet groupState(status: ReturnType<typeof signals>)}
  {@const attention = status.attention}
  {#if status.running}
    {@render spinner(t('有会话运行中', 'Running sessions'))}
  {/if}
  {#if status.unread}
    <span class="state" class:attention role="img" aria-label={attention ? labels.review : labels.done}>
      {#if attention}<CircleAlert size={15} />{:else}<span class="unread-dot"></span>{/if}
    </span>
  {/if}
{/snippet}
{#snippet project(g: ReturnType<typeof folderRows>)}
  {@const expanded = !collapsed.has(g.key)}
  {@const status = signals(g.visible)}
  <div class="project" style:--markers={status.count}>
    <button class="folder" title={g.cwd} aria-expanded={expanded} onclick={() => toggleProject(g.key)}>
      <span class="folder-icon">
        <Folder size={15} />
        <span class="chevron"><ChevronRight size={14} /></span>
      </span>
      <span class="ellipsis">{basename(g.cwd) || t('其他', 'Other')}</span>
      <!-- historyPage keeps active sessions in visible, even past the preview limit. -->
      {#if !expanded}{@render groupState(status)}{/if}
    </button>
    <button class="create" title={t('新会话', 'New chat')} onclick={() => app.enter(g.cwd)}>
      <SquarePen size={14} />
    </button>
  </div>
  {#if expanded}
    <div class="project-rows" transition:disclose>
      {#each g.visible as s (app.historyKey(s.id))}
        {@render session(s)}
      {/each}
      {#if g.count}
        {#if g.extra.length}
          <div transition:disclose>
            {#each g.extra as row (app.historyKey(row.id))}{@render session(row)}{/each}
          </div>
        {/if}
        {@render remaining(g.oldKey, g.count, g.extra.length)}
      {/if}
    </div>
  {/if}
{/snippet}

<nav class="history" aria-label={t('历史会话', 'History')} out:drawer|global>
  <div class="searchbox">
    <Search size={15} />
    <input
      bind:this={input}
      value={query}
      onkeydown={keys}
      oninput={(e) => filter(e.currentTarget.value)}
      placeholder={t('搜索会话', 'Search chats')}
      aria-label={t('搜索会话', 'Search chats')}
    />
    {#if query}<button onclick={clearSearch} aria-label={t('清除', 'Clear')}>
        <X size={14} />
      </button>
    {:else}<kbd>Ctrl K</kbd>{/if}
  </div>
  <div class="heading">
    <div class="modes" role="group" aria-label={t('会话排序', 'Chat order')}>
      <button
        data-mode="projects"
        aria-pressed={mode === 'projects'}
        onclick={() => changeMode('projects')}
      >
        {t('项目', 'Projects')}
      </button>
      <button
        data-mode="recents"
        aria-pressed={mode === 'recents'}
        onclick={() => changeMode('recents')}
      >
        {t('最近', 'Recents')}
      </button>
    </div>
    <button
      title={t('刷新', 'Refresh')}
      aria-disabled={app.historyLoading}
      onclick={() => !app.historyLoading && app.refresh()}
    >
      <RotateCw size={14} />
    </button>
  </div>
  {#if app.scope}
    <button
      class="scope"
      onclick={() => {
        app.history()
        resetList()
      }}
      title={app.scope}
    >
      <ArrowLeft size={14} />{t('全部项目', 'All projects')}
      <span class="ellipsis">{basename(app.scope)}</span>
    </button>
  {/if}
  <div class="items" class:flat={mode === 'recents'} bind:this={list} data-count={items.length}>
    {#if dates.pinned.length}
      <div class="pinned">
        <button class="pinned-heading" aria-expanded={pinsOpen} onclick={() => toggleProject(pinGroup)}>
          {t('置顶', 'Pinned')}
          <span class="chevron"><ChevronRight size={13} /></span>
          {#if !pinsOpen}{@render groupState(signals(dates.pinned))}{/if}
        </button>
        {#if pinsOpen}
          <div transition:disclose>
            {#each dates.pinned as s (app.historyKey(s.id))}{@render session(s, true)}{/each}
          </div>
        {/if}
      </div>
    {/if}
    {#if !items.length}
      <div class="empty" class:wait={app.historyLoading}>
        {app.historyLoading
          ? t('正在读取…', 'Loading…')
          : query
            ? t('没有匹配的会话', 'No matching chats')
            : t('暂无会话', 'No chats yet')}
      </div>
    {:else if mode === 'recents'}
      {#each recentPage.visible as s (app.historyKey(s.id))}{@render session(s)}{/each}
      {#if recentPage.count}
        {#if recentPage.extra.length}
          <div transition:disclose>
            {#each recentPage.extra as s (app.historyKey(s.id))}{@render session(s)}{/each}
          </div>
        {/if}
        {@render remaining('recents', recentPage.count, recentPage.extra.length)}
      {/if}
    {:else}
      {#each shown.slice(0, projects.visible.length) as g (g.key)}{@render project(g)}{/each}
      {#if projects.count}
        {#if projects.extra.length}
          <div transition:disclose>
            {#each shown.slice(projects.visible.length) as g (g.key)}{@render project(g)}{/each}
          </div>
        {/if}
        {@render remaining('projects', projects.count, projects.extra.length)}
      {/if}
    {/if}
  </div>
</nav>

<style>
  .history {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 2;
    width: var(--history-width);
    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--history-bg);
    border-right: 1px solid var(--line);
    user-select: none;
    transition: translate var(--history-motion);
  }
  .history:global([inert]) {
    translate: -100% 0;
  }
  @starting-style {
    .history {
      translate: -100% 0;
    }
  }
  .searchbox,
  .heading,
  .project {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
  }
  .searchbox {
    height: 33px;
    flex: none;
    border-radius: 9px;
    padding: 0 9px;
    margin: 4px 12px 12px;
    background: var(--bg);
    box-shadow: 0 0 0 1px var(--line);
  }
  .searchbox:focus-within {
    box-shadow: 0 0 0 1px var(--subtle);
  }
  input {
    flex: 1;
    min-width: 0;
    background: none;
    outline: none;
    border: 0;
    font: inherit;
    font-size: 13px;
    color: var(--ink);
  }
  kbd {
    font: 11px var(--sans);
    color: var(--subtle);
  }
  .heading {
    font-size: 12px;
    justify-content: space-between;
    padding: 0 13px 7px 11px;
    flex: none;
  }
  .modes {
    display: flex;
    gap: 2px;
  }
  .modes button[data-mode] {
    padding: 0 9px;
    height: 26px;
    font-weight: 500;
    border-radius: 7px;
  }
  .modes button[aria-pressed='true'] {
    color: var(--ink);
    background: color-mix(in srgb, var(--ink) 7%, transparent);
  }
  .scope {
    justify-content: start;
    margin: 0 10px 4px;
    padding: 5px 9px;
    color: var(--muted);
    font-size: 12px;
  }
  .scope span {
    margin-left: auto;
    max-width: 50%;
  }
  .heading button,
  .create,
  .searchbox button {
    height: 24px;
    min-width: 24px;
    color: var(--muted);
    font-size: 12px;
  }
  .items {
    --status-width: 24px;
    --status-inset: 9px;
    flex: 1 1 0;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    padding: 0 9px 22px;
    overscroll-behavior: contain;
  }
  .load-more {
    height: 1px;
  }
  .pinned:not(:last-child) {
    margin-bottom: 7px;
  }
  .flat .pinned:not(:last-child) {
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .pinned-heading {
    display: flex;
    width: 100%;
    justify-content: flex-start;
    height: 28px;
    gap: 5px;
    padding: 0 var(--status-inset) 0 10px;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
  }
  .session {
    position: relative;
  }
  .pin-chat {
    position: absolute;
    inset: 4px var(--status-inset) auto auto;
    width: var(--status-width);
    height: 24px;
    color: var(--muted);
    opacity: 0;
    pointer-events: none;
  }
  .session:hover .pin-chat,
  .pin-chat:focus-visible {
    opacity: 1;
    pointer-events: auto;
  }
  .session:is(:hover, :has(.pin-chat:focus-visible)):has(.pin-chat) time {
    opacity: 0;
  }
  .session:has(.state) .pin-chat {
    right: calc(var(--status-inset) + var(--status-width));
  }
  .session:is(:hover, :has(.pin-chat:focus-visible)):has(.pin-chat) .ellipsis:has(+ .state) {
    margin-right: var(--status-width);
  }
  .project {
    --marker-gap: 9px;
    --status-space: calc(
      var(--markers) * var(--status-width) + max(0, var(--markers) - 1) * var(--marker-gap)
    );
    position: relative;
    height: 32px;
    gap: 0;
    padding-right: var(--status-inset);
  }
  .project-rows {
    padding-bottom: 7px;
  }
  .folder {
    flex: 1;
    min-width: 0;
    justify-content: flex-start;
    gap: 0;
    height: 100%;
    padding: 0 0 0 10px;
    font-size: 13px;
    font-weight: 500;
    color: var(--muted);
  }
  .folder .ellipsis {
    margin-inline: 9px calc(var(--status-width) + 5px);
  }
  .folder:hover {
    background: none;
  }
  .folder-icon {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 15px;
  }
  .chevron {
    display: grid;
    place-items: center;
    transition:
      transform 180ms var(--ease-out),
      opacity 110ms var(--ease-out);
  }
  [aria-expanded='true'] .chevron {
    transform: rotate(90deg);
  }
  .folder-icon > :global(svg) {
    transition: opacity 110ms var(--ease-out);
  }
  .folder-icon .chevron {
    position: absolute;
    inset: 0;
    opacity: 0;
  }
  .folder:is(:hover, :focus-visible) .folder-icon > :global(svg) {
    opacity: 0;
  }
  .folder:is(:hover, :focus-visible) .chevron {
    opacity: 1;
  }
  /* Reserve the same slots on either side of a disclosure. Status belongs
     to the right column, the new-chat hit target stays immediately before it. */
  .folder[aria-expanded='true'] {
    padding-right: var(--status-space);
  }
  .create {
    position: absolute;
    right: calc(var(--status-inset) + var(--status-space));
    width: var(--status-width);
    opacity: 0;
    pointer-events: none;
    transition:
      opacity 120ms var(--ease-out),
      background-color 130ms var(--ease-out);
  }
  .folder .state + .state {
    margin-left: var(--marker-gap);
  }
  .project:hover .create,
  .create:focus-visible {
    opacity: 1;
    pointer-events: auto;
  }
  .project:hover,
  .session:hover,
  .pointed {
    background: var(--hover);
    border-radius: 8px;
  }
  .active,
  .session.active:hover {
    background: color-mix(in srgb, var(--ink) 8%, transparent);
    border-radius: 8px;
  }
  .main,
  .more {
    display: flex;
    width: 100%;
    justify-content: flex-start;
    gap: 10px;
    padding: 0 var(--status-inset) 0 34px;
    height: 32px;
    text-align: left;
    font: var(--ui-font);
  }
  .more.overall {
    padding-left: 10px;
    margin-top: 5px;
  }
  .main:hover {
    background: none;
  }
  .flat .main,
  .pinned .main,
  .flat .more {
    padding-left: 10px;
  }
  time,
  .state {
    flex: none;
    min-width: var(--status-width);
    margin-left: auto;
    color: var(--subtle);
  }
  time {
    font-size: 11.5px;
    white-space: nowrap;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .state {
    display: inline-grid;
    place-items: center;
    height: 20px;
  }
  .session.active time {
    color: var(--muted);
  }
  .state.attention {
    color: var(--ink);
  }
  .state.running :global(.spin) {
    animation-duration: 1.8s;
  }
  .more,
  .empty {
    font-size: 12px;
    color: var(--muted);
  }
  .empty {
    padding: 12px;
  }
</style>
