<script lang="ts">
  import { tick, onMount } from 'svelte'
  import {
    Archive,
    ArchiveRestore,
    Settings,
    CircleAlert,
    ChevronRight,
    Folder,
    Pencil,
    Pin,
    PinOff,
    SquarePen,
    RotateCw,
    ArrowLeft,
  } from 'lucide-svelte'
  import Segmented from './Segmented.svelte'
  import RunIcon from './RunIcon.svelte'
  import { disclose, trackReorder } from './motion'
  import Sidebar from './Sidebar.svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { historyRows, historyPage } from './historyRows'
  import { dragSession } from './sessionDrag'
  import { basename, search, type Session } from './claude'
  import {
    archiveGroup,
    archivedSessions,
    historyView,
    isSavedSession,
    pinGroup,
    pinnedSessions,
    rememberHistory,
    setArchived,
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
  let sidebar: ReturnType<typeof Sidebar>
  export function focusSearch(select = false) {
    sidebar.focusSearch(select)
  }
  const items = $derived(query.trim() ? search(app.sessions, query) : app.sessions)
  $effect.pre(() => {
    if (!ui.retiring || !list) return
    const move = trackReorder(list)
    if (move) void tick().then(move)
  })
  const regular = $derived(items.filter((s) => !archivedSessions.has(s.id)))
  const archived = $derived(items.filter((s) => archivedSessions.has(s.id)))
  let now = $state(Date.now())
  onMount(() => {
    const timer = setInterval(() => {
      now = Date.now()
    }, 60000)
    return () => clearInterval(timer)
  })
  // The full index may contain thousands of chats. Resolve live state once
  // per open tab rather than walking all tabs for every historical row.
  const kept = $derived(
    new Set(ui.tabs.filter((w) => w === app || app.sessionState(w.rowId)).map((w) => w.rowId)),
  )
  function keep(id: string) {
    return kept.has(id)
  }
  function signals(rows: Session[]) {
    const states = rows.map((s) => app.sessionState(s.id))
    const attention = states.includes('review') || states.includes('check')
    const running = states.includes('running')
    const unread = attention || states.includes('done')
    return { attention, running, unread }
  }
  const dates = $derived(historyRows(regular, now, keep, !!query.trim(), pinnedSessions))
  const pinsOpen = $derived(!collapsed.has(pinGroup))
  const archiveOpen = $derived(!collapsed.has(archiveGroup))
  const archivePage = $derived(
    historyPage(archived, [], 50, (s) => keep(s.id), expandedRows[archiveGroup] || 0),
  )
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
  let revealing = $state('')
  async function reveal(key: string) {
    revealing = key
    expandedRows[key] = expandedRows[key] ? 0 : step(key)
    cursor = ''
    await tick()
    revealing = ''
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
    const visible =
      mode === 'recents'
        ? recents
        : shown.flatMap((g) => (collapsed.has(g.key) ? [] : [...g.visible, ...g.extra]))
    const rows = [
      ...(pinsOpen ? dates.pinned : []),
      ...visible,
      ...(archiveOpen ? archivePage.visible : []),
      ...(archiveOpen ? archivePage.extra : []),
    ]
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

{#snippet session(s: Session, overflow = '')}
  {@const state = app.sessionState(s.id)}
  {@const removing = ui.removing(s.id)}
  <div
    class="session sidebar-row"
    class:active={app.isCurrent(s.id)}
    class:pointed={s.id === cursor}
    aria-busy={removing || undefined}
    inert={removing}
    transition:disclose={!ui.retiring && !(overflow && revealing === overflow)}
  >
    <button
      class="main"
      data-session-id={s.id}
      onpointerdown={(event) => dragSession(event, s)}
      aria-current={app.isCurrent(s.id) ? 'page' : undefined}
      title={s.title + '\n' + s.cwd}
      onclick={() => choose(s)}
    >
      <span class="ellipsis">{s.title || t('未命名会话', 'Untitled')}</span>
      {#if removing}
        {@render spinner(t('正在移到回收站', 'Moving to Recycle Bin'))}
      {:else if state === 'running'}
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
    {#if isSavedSession(s.id)}
      {@const restore = archivedSessions.has(s.id)}
      {@const pinned = pinnedSessions.has(s.id)}
      {@const label = restore
        ? t('取消归档', 'Unarchive chat')
        : pinned
          ? t('取消置顶', 'Unpin chat')
          : t('置顶', 'Pin chat')}
      <button
        class="row-action"
        class:pin-chat={!restore}
        class:unarchive-chat={restore}
        title={label}
        aria-label={label}
        onclick={async (event) => {
          if (restore) setArchived(s.id, false)
          else setPinned(s.id, !pinned)
          if (event.detail) return
          await tick()
          const next = list.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(s.id)}"]`)
          const focus = next ?? list.querySelector<HTMLElement>('.section-heading, .main, .more')
          focus?.focus()
        }}
      >
        {#if restore}<ArchiveRestore size={14} />{:else if pinned}<PinOff size={14} />{:else}<Pin
            size={14}
          />{/if}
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
    transition:disclose={!ui.retiring}
    data-older={key}
    aria-expanded={!!expandedRows[key]}
    onclick={async (event) => {
      const button = event.currentTarget
      await reveal(key)
      if (!expandedRows[key]) {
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
{#snippet pageRows(page: typeof recentPage, key: string)}
  <!-- Promotion across the preview boundary must preserve the same DOM row. -->
  {#each [...page.visible, ...page.extra] as s, i (app.historyKey(s.id))}
    {@render session(s, i >= page.visible.length ? key : '')}
  {/each}
  {#if page.count}
    {@render remaining(key, page.count, page.extra.length)}
  {/if}
{/snippet}
{#snippet groupState(status: ReturnType<typeof signals>)}
  {@const attention = status.attention}
  {#if status.unread}
    <span class="state" class:attention role="img" aria-label={attention ? labels.review : labels.done}>
      {#if attention}<CircleAlert size={15} />{:else}<span class="unread-dot"></span>{/if}
    </span>
  {/if}
  {#if status.running}
    {@render spinner(t('有会话运行中', 'Running sessions'))}
  {/if}
{/snippet}
{#snippet project(g: ReturnType<typeof folderRows>, overflow: boolean)}
  {@const expanded = !collapsed.has(g.key)}
  {@const status = expanded ? undefined : signals(g.visible)}
  <div
    class="project-group"
    transition:disclose={!ui.retiring && !(overflow && revealing === 'projects')}
  >
    <div class="project sidebar-row">
      <button class="folder" title={g.cwd} aria-expanded={expanded} onclick={() => toggleProject(g.key)}>
        <span class="folder-icon">
          <Folder size={15} />
          <span class="chevron"><ChevronRight size={14} /></span>
        </span>
        <span class="ellipsis">{basename(g.cwd) || t('其他', 'Other')}</span>
        <!-- historyPage keeps active sessions in visible, even past the preview limit. -->
        {#if status}{@render groupState(status)}{/if}
      </button>
      <button class="create row-action" title={t('新会话', 'New chat')} onclick={() => app.enter(g.cwd)}>
        {#if !status?.running}<SquarePen size={14} />{/if}
      </button>
    </div>
    {#if expanded}
      <div class="project-rows" transition:disclose>
        {@render pageRows(g, g.oldKey)}
      </div>
    {/if}
  </div>
{/snippet}

<Sidebar
  history
  bind:this={sidebar}
  label={t('历史会话', 'History')}
  searchLabel={t('搜索会话', 'Search chats')}
  bind:query={() => query, filter}
  onkeydown={keys}
>
  <div class="heading">
    <Segmented
      variant="modes"
      label={t('会话排序', 'Chat order')}
      value={mode}
      options={[
        { value: 'projects', label: t('项目', 'Projects') },
        { value: 'recents', label: t('最近', 'Recents') },
      ] as const}
      onchange={changeMode}
    />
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
      <div class="pinned" out:disclose={!ui.retiring}>
        <button
          class="section-heading pinned-heading"
          aria-expanded={pinsOpen}
          onclick={() => toggleProject(pinGroup)}
        >
          {t('置顶', 'Pinned')}
          <span class="chevron"><ChevronRight size={13} /></span>
          {#if !pinsOpen}{@render groupState(signals(dates.pinned))}{/if}
        </button>
        {#if pinsOpen}
          <div transition:disclose>
            {#each dates.pinned as s (app.historyKey(s.id))}{@render session(s)}{/each}
          </div>
        {/if}
      </div>
    {/if}
    {#if mode === 'recents'}
      {@render pageRows(recentPage, 'recents')}
    {:else}
      {#each shown as g, i (g.key)}{@render project(g, i >= projects.visible.length)}{/each}
      {#if projects.count}
        {@render remaining('projects', projects.count, projects.extra.length)}
      {/if}
    {/if}
    {#if archived.length}
      <div class="archive" out:disclose={!ui.retiring}>
        <button
          class="section-heading archive-heading"
          aria-expanded={archiveOpen}
          onclick={() => toggleProject(archiveGroup)}
        >
          <Archive size={14} />
          {t('已归档', 'Archived')}
          {archived.length}
          <span class="chevron"><ChevronRight size={13} /></span>
          {#if !archiveOpen}{@render groupState(signals(archived))}{/if}
        </button>
        {#if archiveOpen}
          <div transition:disclose>
            {@render pageRows(archivePage, archiveGroup)}
          </div>
        {/if}
      </div>
    {/if}
    {#if !items.length}
      <div class="empty" class:wait={app.historyLoading} in:disclose={!ui.retiring}>
        {app.historyLoading
          ? t('正在读取…', 'Loading…')
          : query
            ? t('没有匹配的会话', 'No matching chats')
            : t('暂无会话', 'No chats yet')}
      </div>
    {/if}
  </div>
  <footer>
    <button class="settings-link" aria-keyshortcuts="Control+," onclick={() => app.show('settings')}>
      <Settings size={16} />{t('设置', 'Settings')}<kbd>Ctrl ,</kbd>
    </button>
  </footer>
</Sidebar>

<style>
  footer {
    margin: 0 11px;
    padding: 7px 0 10px;
    flex: none;
  }
  .settings-link {
    justify-content: start;
    width: 100%;
    height: 35px;
    padding: 0 11px;
    gap: 10px;
    font-size: 13px;
  }
  .settings-link:hover {
    background: color-mix(in srgb, var(--ink) 6%, transparent);
  }
  .settings-link kbd {
    margin-left: auto;
    opacity: 0;
    transition: opacity 140ms var(--ease-out);
  }
  .settings-link:is(:hover, :focus-visible) kbd {
    opacity: 1;
  }
  .heading,
  .project {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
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
  .heading button {
    height: 24px;
    min-width: 24px;
    color: var(--muted);
    font-size: 12px;
  }
  .items {
    --status-width: 24px;
    --status-inset: 9px;
  }
  .project-group {
    /* Headings and titles must stay legible as projects cross. */
    background: var(--history-bg);
  }
  .pinned:not(:last-child) {
    margin-bottom: 7px;
  }
  .flat .pinned:not(:last-child) {
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .section-heading {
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
  .session,
  .project {
    position: relative;
  }
  .row-action {
    position: absolute;
    inset: 4px var(--status-inset) auto auto;
    width: var(--status-width);
    height: 24px;
    color: var(--muted);
    opacity: 0;
    pointer-events: none;
  }
  .sidebar-row:hover .row-action,
  .row-action:focus-visible {
    opacity: 1;
    pointer-events: auto;
  }
  .session:is(:hover, :has(.row-action:focus-visible)):has(.row-action) time,
  .project:is(:hover, :has(.create:focus-visible)) .state:last-child:not(.running) {
    opacity: 0;
  }
  .session:has(.state) .row-action {
    right: calc(var(--status-inset) + var(--status-width));
  }
  .session:is(:hover, :has(.row-action:focus-visible)):has(.row-action) .ellipsis:has(+ .state) {
    margin-right: var(--status-width);
  }
  .project {
    gap: 0;
    padding-right: var(--status-inset);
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
    margin-inline: 9px 5px;
  }
  .folder .ellipsis:last-child {
    margin-right: calc(var(--status-width) + 5px);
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
  .create {
    transition:
      opacity 120ms var(--ease-out),
      background-color 130ms var(--ease-out);
  }
  .folder .state + .state {
    margin-left: 9px;
  }
  .main,
  .more {
    display: flex;
    width: 100%;
    justify-content: flex-start;
    gap: 10px;
    padding: 0 var(--status-inset) 0 34px;
    height: var(--row-height);
    text-align: left;
    font: var(--ui-font);
  }
  .main:hover {
    background: none;
  }
  .flat .main,
  .pinned .main,
  .archive .main,
  .archive .more,
  .items > .more {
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
