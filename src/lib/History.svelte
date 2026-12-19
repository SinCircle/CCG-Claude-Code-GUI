<script lang="ts">
  import { tick, onMount } from 'svelte'
  import {
    Search,
    CircleAlert,
    ChevronDown,
    ChevronRight,
    Folder,
    Pencil,
    SquarePen,
    RotateCw,
    X,
    ArrowLeft,
  } from 'lucide-svelte'
  import RunIcon from './RunIcon.svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { historyRows, historyPage } from './historyRows'
  import { basename, search, type Session } from './claude'
  import { historyView, rememberHistory, type HistoryMode } from './historyPreferences'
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
  const dates = $derived(historyRows(items, now, keep, !!query.trim()))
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
    if (e.isComposing) return
    if (e.key === 'Escape' && query) {
      e.preventDefault()
      filter('')
      return
    }
    const rows =
      mode === 'recents'
        ? recents
        : shown.flatMap((g) => (collapsed.has(g.key) ? [] : [...g.visible, ...g.extra]))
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

{#snippet session(s: Session)}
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
        <span class="state running">
          <RunIcon state="running" label={t('会话运行中', 'Session running')} />
        </span>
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
{#snippet project(g: ReturnType<typeof folderRows>)}
  {@const expanded = !collapsed.has(g.key)}
  <div class="project">
    <button class="folder" title={g.cwd} aria-expanded={expanded} onclick={() => toggleProject(g.key)}>
      <span class="folder-icon"><Folder size={15} /></span>
      <span class="chevron">
        {#if expanded}<ChevronDown size={14} />{:else}<ChevronRight size={14} />{/if}
      </span>
      <span class="ellipsis">{basename(g.cwd) || t('其他', 'Other')}</span>
    </button>
    <button class="create" title={t('新会话', 'New chat')} onclick={() => app.enter(g.cwd)}>
      <SquarePen size={14} />
    </button>
  </div>
  {#if expanded}
    {#each g.visible as s (app.historyKey(s.id))}
      {@render session(s)}
    {/each}
    {#if g.count}
      {#each g.extra as row (app.historyKey(row.id))}{@render session(row)}{/each}
      {@render remaining(g.oldKey, g.count, g.extra.length)}
    {/if}
  {/if}
{/snippet}

<nav class="history" aria-label={t('历史会话', 'History')}>
  <div class="searchbox">
    <Search size={15} />
    <input
      value={query}
      onkeydown={keys}
      oninput={(e) => filter(e.currentTarget.value)}
      placeholder={t('搜索会话', 'Search chats')}
      aria-label={t('搜索会话', 'Search chats')}
    />
    {#if query}<button onclick={() => filter('')} aria-label={t('清除', 'Clear')}>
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
        {#each recentPage.extra as s (app.historyKey(s.id))}{@render session(s)}{/each}
        {@render remaining('recents', recentPage.count, recentPage.extra.length)}
      {/if}
    {:else}
      {#each shown.slice(0, projects.visible.length) as g (g.key)}{@render project(g)}{/each}
      {#if projects.count}
        {#each shown.slice(projects.visible.length) as g (g.key)}{@render project(g)}{/each}
        {@render remaining('projects', projects.count, projects.extra.length)}
      {/if}
    {/if}
  </div>
</nav>

<style>
  .history {
    width: var(--history-width);
    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--history-bg);
    border-right: 1px solid var(--line);
    user-select: none;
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
  .project {
    height: 32px;
    gap: 0;
    padding-right: 4px;
  }
  .session + .project,
  .more + .project {
    margin-top: 7px;
  }
  .folder {
    flex: 1;
    min-width: 0;
    justify-content: flex-start;
    gap: 9px;
    padding: 5px 10px;
    font-size: 13px;
    font-weight: 500;
    color: var(--muted);
  }
  .folder:hover {
    background: none;
  }
  .folder-icon,
  .chevron {
    display: flex;
    width: 15px;
    align-items: center;
  }
  .chevron,
  .folder:hover .folder-icon {
    display: none;
  }
  .folder:hover .chevron {
    display: flex;
  }
  .create {
    opacity: 0;
  }
  .project:hover .create,
  .project:focus-within .create {
    opacity: 1;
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
    padding: 0 9px 0 34px;
    height: 32px;
    text-align: left;
    font: 400 13px/20px var(--sans);
  }
  .more.overall {
    padding-left: 10px;
    margin-top: 5px;
  }
  .main:hover {
    background: none;
  }
  .flat .main,
  .flat .more {
    padding-left: 10px;
  }
  time,
  .state {
    flex: none;
    min-width: 24px;
    margin-left: auto;
    color: var(--subtle);
  }
  time {
    font-size: 11.5px;
    white-space: nowrap;
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  .state {
    display: inline-grid;
    place-items: center;
    height: 20px;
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
