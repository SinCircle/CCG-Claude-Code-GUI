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
    ArrowLeft,
    ListFilter,
  } from 'lucide-svelte'
  import Segmented from './Segmented.svelte'
  import RunIcon from './RunIcon.svelte'
  import RowIndicator from './RowIndicator.svelte'
  import { disclose, trackReorder } from './motion'
  import Sidebar from './Sidebar.svelte'
  import SearchProcess from './SearchProcess.svelte'
  import { ui, t } from './session.svelte'
  import { dailyUpdates } from './dailyUpdates.svelte'
  import { onboarding } from './onboarding.svelte'
  const app = $derived(ui.app)
  import { historyRows, historyPage, projectChats, projectPage } from './historyRows'
  import { dragProject, dragSession } from './sessionDrag'
  import { basename, normalize, type Session } from './claude'
  import { invoke } from '@tauri-apps/api/core'
  import { chatDetails, matchingMetadata, matchesFilters, findInRows, type TextHit } from './chatLibrary'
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
  const projectHint = $props.id()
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
  const term = $derived(query.trim())
  const emptyFilters = () => ({ project: '', since: '', until: '', tag: '' })
  let filters = $state(emptyFilters())
  let filtering = $state(false)
  const filtered = $derived(!!(filters.tag || filters.since || filters.until || filters.project))
  const wide = $derived(!!term || filtering || filtered)
  export function isWide() {
    return wide
  }
  const projectsList = $derived([...new Set(app.sessions.map((s) => s.cwd))].filter(Boolean))
  const tags = $derived(
    [...new Set(app.sessions.flatMap((s) => chatDetails.get(s.id)?.tags || []))].sort(),
  )
  const candidates = $derived(
    filtered ? app.sessions.filter((s) => matchesFilters(s, filters)) : app.sessions,
  )
  const matches = $derived(term ? matchingMetadata(candidates, term) : new Set<string>())
  let includeProcess = $state(false)
  let hits = $state.raw(new Map<string, TextHit[]>())
  let searching = $state(false)
  let incomplete = $state(false)
  const results = $derived({ hits, searching, incomplete })
  let heldResults = $state.raw<typeof results>()
  const displayed = $derived(heldResults ?? results)
  const items = $derived(
    term ? candidates.filter((s) => matches.has(s.id) || displayed.hits.has(s.id)) : candidates,
  )
  $effect(() => {
    const needle = term
    const process = includeProcess
    hits = new Map()
    searching = !!needle
    incomplete = false
    if (!needle) return

    // Switching workspaces rebuilds app.sessions. Keep hits and misses for this
    // query so choosing a result never clears the list or restarts a disk scan.
    const checked = new Map<string, number>()
    const found = new Map<string, TextHit[]>()
    let pending: Session[] = []
    let busy = new Set<string>()
    let cancelled = false
    let timer = 0
    let running = false
    function record(s: Session, matches?: TextHit[]) {
      checked.set(s.id, s.updated)
      if (matches?.length) found.set(s.id, matches)
      else found.delete(s.id)
    }
    async function scan() {
      timer = 0
      running = true
      try {
        const { Feed } = await import('./fold/feed')
        while (!cancelled && pending.length) {
          const rows = pending
          pending = []
          const available = new Map(rows.map((s) => [s.id, s]))
          for (const w of ui.tabs) {
            const session = available.get(w.rowId)
            if (!session || !w.events.length) continue
            const timeline = new Feed().display(w.events, w.busy)
            record(session, findInRows(timeline, needle, w.lang, process, w.busy).slice(0, 3))
            available.delete(w.rowId)
          }
          if (available.size !== rows.length) hits = new Map(found)
          const saved = [...available.values()].filter((s) => isSavedSession(s.id))
          // Yield early results without interrupting a batch on navigation.
          for (let start = 0; start < saved.length && !cancelled;) {
            const batch = saved.slice(start, start + (start ? 96 : 16))
            const page = await invoke<Record<string, TextHit[]>>('search_messages', {
              query: needle,
              ids: batch.map((s) => s.id),
              includeProcess: process,
            })
            if (cancelled) return
            const changed = batch.some((s) => page[s.id]?.length || found.has(s.id))
            for (const s of batch) record(s, page[s.id])
            if (changed) hits = new Map(found)
            start += batch.length
          }
          pending = pending.filter((s) => checked.get(s.id) !== s.updated)
        }
      } catch {
        if (!cancelled) incomplete = true
      } finally {
        running = false
        if (!cancelled) searching = false
      }
    }
    $effect(() => {
      // Completion doesn't always change the timestamp used for sorting.
      const nextBusy = new Set(ui.tabs.filter((w) => w.busy).map((w) => w.rowId))
      for (const id of busy) if (!nextBusy.has(id)) checked.delete(id)
      busy = nextBusy
      pending = candidates.filter((s) => checked.get(s.id) !== s.updated)
      if (!running && !timer) {
        if (!pending.length) searching = false
        else timer = window.setTimeout(scan, 190)
      }
    })
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  })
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
    // Never promote a selected match from a later page during a search.
    return !term && kept.has(id)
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
  const emptyProjects = $derived(
    term || filtered
      ? []
      : app.emptyProjects.filter((cwd) => !app.scope || normalize(cwd) === normalize(app.scope)),
  )
  const projects = $derived(
    projectPage(dates, app.projectOrder, emptyProjects, keep, expandedRows.projects || 0),
  )
  function resetList() {
    cursor = ''
    list.scrollTop = 0
  }
  function filter(value: string) {
    query = value
    if (!value.trim()) includeProcess = false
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
    const { key } = group
    const oldKey = 'old/' + key
    const page = projectChats(group, term ? 30 : 6, keep, expandedRows[oldKey] || 0)
    return { key, cwd: group.cwd, oldKey, ...page }
  }
  const shown = $derived([...projects.visible, ...projects.extra].map(folderRows))
  function startProjectDrag(event: PointerEvent, cwd: string) {
    const gesture = dragProject(event, cwd, list, reorder)
    if (!gesture || !term) return
    // Keep the drop target still if a batch of search results arrives
    // or the progress line disappears under a captured pointer.
    heldResults = results
    gesture.addEventListener('abort', () => (heldResults = undefined), { once: true })
  }
  function reorder(from: string, to: string, after: boolean) {
    const move = trackReorder(list)
    boundaries[boundaryKey('projects')] = ''
    app.reorderProject(from, to, after)
    if (move) void tick().then(move)
  }
  async function moveFolder(event: KeyboardEvent, key: string) {
    if (!event.altKey || !key || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    const folder = event.currentTarget as HTMLButtonElement
    const down = event.key === 'ArrowDown'
    const index = shown.findIndex((g) => g.key === key)
    const target = shown[index + (down ? 1 : -1)]
    if (!target?.key) return
    reorder(key, target.key, down)
    await tick()
    folder.focus({ preventScroll: true })
    folder.scrollIntoView({ block: 'nearest' })
  }
  // Keep the button next to the same preview row if an earlier session is
  // removed. A promoted row must not jump over it during the collapse.
  const boundaries = $state<Record<string, string>>({})
  const boundaryKey = (key: string) => (term ? 'search/' + key : key)
  function withBoundary<T>(rows: T[], count: number, key: string, id: (item: T) => string) {
    const anchor = expandedRows[key] && boundaries[boundaryKey(key)]
    const end = anchor ? rows.findIndex((row) => id(row) === anchor) + 1 : 0
    const result: (T | null)[] = rows
    result.splice(Math.min(end || count, count), 0, null)
    return result
  }
  const projectRows = $derived(
    withBoundary([...shown], projects.visible.length, 'projects', (g) => g.key),
  )
  function step(key: string) {
    return key === 'recents' ? 50 : 30
  }
  let revealing = $state('')
  async function reveal(key: string, last: string) {
    revealing = key
    boundaries[boundaryKey(key)] = expandedRows[key] ? '' : last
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
  async function choose(s: Session, index = 0) {
    const hit = displayed.hits.get(s.id)?.[index],
      needle = term
    const process = includeProcess
    await app.choose(s)
    if (needle !== term || process !== includeProcess || !ui.app.isCurrent(s.id)) return
    if (hit && needle) {
      ui.app.find = { term: needle, index, target: hit, includeProcess: process }
      return
    }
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

{#snippet highlight(text: string)}
  {@const start = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1}
  {#if start < 0}{text}{:else}{text.slice(0, start)}<mark>
      {text.slice(start, start + term.length)}
    </mark>{text.slice(start + term.length)}{/if}
{/snippet}

{#snippet preview(text: string)}
  {@const start = text.toLowerCase().indexOf(term.toLowerCase())}
  <span class="snippet" title={text}>
    {#if start < 0}
      <span>{text}</span>
    {:else}
      {#if start}<span class="before"><bdi>{text.slice(0, start)}</bdi></span>{/if}
      <mark>{text.slice(start, start + term.length)}</mark>
      <span>{text.slice(start + term.length)}</span>
    {/if}
  </span>
{/snippet}

{#snippet spinner(label: string)}
  <span class="state running">
    <RunIcon state="running" {label} />
  </span>
{/snippet}

{#snippet session(s: Session, overflow = '')}
  {@const state = app.sessionState(s.id)}
  {@const removing = ui.removing(s.id)}
  {@const previews = displayed.hits.get(s.id)}
  {@const firstInTitle = previews?.[0]?.snippet === s.title}
  {@const hasPreview = previews && (!firstInTitle || previews.length > 1)}
  <div
    class="session sidebar-row"
    class:active={app.isCurrent(s.id)}
    class:pointed={s.id === cursor}
    aria-busy={removing || undefined}
    inert={removing}
    transition:disclose|global={!ui.retiring && !(revealing && revealing === overflow)}
  >
    <button
      class="main"
      class:matched={!!hasPreview}
      data-session-id={s.id}
      onpointerdown={(event) => dragSession(event, s)}
      aria-current={app.isCurrent(s.id) ? 'page' : undefined}
      title={s.title + '\n' + s.cwd}
      onclick={() => choose(s)}
    >
      <span class="row-text">
        <span class="ellipsis">{@render highlight(s.title || t('未命名会话', 'Untitled'))}</span>
        {#if previews && !firstInTitle}{@render preview(previews[0].snippet)}{/if}
      </span>
      {#if chatDetails.get(s.id)?.tags.length && !hasPreview}
        {@const labels = chatDetails.get(s.id)!.tags}
        {@const visible =
          labels.find(
            (tag) => term && tag.toLowerCase().includes(term.toLowerCase().replace(/^#/, '')),
          ) ||
          filters.tag ||
          labels[0]}
        <span class="chat-tag ellipsis" title={labels.join(' · ')}>
          {@render highlight('#' + visible)}
        </span>
      {/if}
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
      {/if}
    </button>
    {#if previews}
      {#each previews.slice(1) as hit, i}
        <button
          class="extra-hit"
          onpointerdown={(event) => dragSession(event, s)}
          onclick={() => choose(s, i + 1)}
        >
          {@render preview(hit.snippet)}
        </button>
      {/each}
    {/if}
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

{#snippet nextPage(key: string, count: number, loaded: number)}
  {#if loaded && loaded < count}
    {#key loaded}<div class="load-more" aria-hidden="true" use:loadMore={key}></div>{/key}
  {/if}
{/snippet}
{#snippet remaining(key: string, last: string)}
  <button
    class="more"
    transition:disclose={!ui.retiring}
    data-older={key}
    aria-expanded={!!expandedRows[key]}
    onclick={async (event) => {
      const button = event.currentTarget
      await reveal(key, last)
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
  <!-- Keep one keyed list so promotion preserves the original session row.
       The control stays at the boundary. Only the paging sentinel travels. -->
  {#each withBoundary([...page.visible, ...page.extra], page.visible.length, key, (s) => s.id) as s, i (s ? app.historyKey(s.id) : null)}
    {#if s}
      {@render session(s, i > page.visible.length ? key : '')}
    {:else if page.count}
      {@render remaining(key, page.visible.at(-1)?.id ?? '')}
    {/if}
  {/each}
  {@render nextPage(key, page.count, page.extra.length)}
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
  {@const status = expanded ? undefined : signals([...g.visible, ...g.extra])}
  <div
    class="project-group"
    data-project-key={g.key}
    transition:disclose|global={!ui.retiring && !(revealing === 'projects' && overflow)}
  >
    <div class="project sidebar-row">
      <button
        class="folder"
        title={g.cwd}
        aria-expanded={expanded}
        aria-describedby={g.key ? projectHint : undefined}
        onkeydown={(e) => moveFolder(e, g.key)}
        onpointerdown={(e) => startProjectDrag(e, g.cwd)}
        onclick={() => toggleProject(g.key)}
      >
        <RowIndicator><Folder size={15} /></RowIndicator>
        <span class="ellipsis">{basename(g.cwd) || t('其他', 'Other')}</span>
        {#if status}{@render groupState(status)}{/if}
      </button>
      <button class="create row-action" title={t('新会话', 'New chat')} onclick={() => app.enter(g.cwd)}>
        <SquarePen size={14} />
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
  {wide}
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
    {#if term}
      <SearchProcess
        enabled={includeProcess}
        toggle={() => {
          includeProcess = !includeProcess
          resetList()
        }}
      />
    {/if}
    <button
      class="filter-toggle"
      class:enabled={filtered || filtering}
      aria-expanded={filtering}
      title={t('筛选会话', 'Filter chats')}
      aria-label={t('筛选会话', 'Filter chats')}
      onclick={() => (filtering = !filtering)}
    >
      <ListFilter size={15} />
    </button>
  </div>
  {#if filtering}
    <div class="chat-filters">
      <select
        bind:value={filters.project}
        title={filters.project}
        aria-label={t('筛选项目', 'Filter project')}
      >
        <option value="">{t('全部项目', 'All projects')}</option>
        {#each projectsList as path}<option value={path}>{basename(path)} · {path}</option>{/each}
      </select>
      <select bind:value={filters.tag} aria-label={t('筛选标签', 'Filter tags')}>
        <option value="">{t('全部标签', 'All tags')}</option>
        {#each tags as tag}<option value={tag}>#{tag}</option>{/each}
      </select>
      <label>
        {t('更新自', 'From')}<input type="date" max={filters.until} bind:value={filters.since} />
      </label>
      <label>
        {t('更新至', 'Until')}<input type="date" min={filters.since} bind:value={filters.until} />
      </label>
      {#if filtered}<button
          onclick={() => {
            filters = emptyFilters()
            resetList()
          }}
        >
          {t('清除筛选', 'Clear filters')}
        </button>{/if}
    </div>
  {/if}
  {#if displayed.incomplete || displayed.searching}<div class="search-status" role="status">
      {displayed.incomplete
        ? t('部分正文未能检索', 'Some messages could not be searched')
        : t('正在搜索正文…', 'Searching messages…')}
    </div>{/if}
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
  <span hidden id={projectHint}>
    {t(
      '拖动或按 Alt 加上下方向键排序，拖到对话区引用文件夹',
      'Drag or use Alt and the arrow keys to reorder. Drop in a chat to reference this folder.',
    )}
  </span>
  <div
    class="items"
    class:flat={mode === 'recents'}
    bind:this={list}
    data-count={items.length}
    aria-busy={app.historyLoading}
  >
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
    <div class="history-page">
      {#if mode === 'recents'}
        {@render pageRows(recentPage, 'recents')}
      {:else}
        {#each projectRows as g, i (g?.key ?? null)}
          {#if g}
            {@render project(g, i > projects.visible.length)}
          {:else if projects.count}
            {@render remaining('projects', projects.visible.at(-1)?.key ?? '')}
          {/if}
        {/each}
        {@render nextPage('projects', projects.count, projects.extra.length)}
      {/if}
    </div>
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
    {#if !items.length && !displayed.searching && (mode === 'recents' || !emptyProjects.length)}
      <div class="empty" class:wait={app.historyLoading} in:disclose={!ui.retiring}>
        {app.historyLoading
          ? t('正在读取…', 'Loading…')
          : query || filtered
            ? t('没有匹配的会话', 'No matching chats')
            : t('暂无会话', 'No chats yet')}
      </div>
    {/if}
  </div>
  <footer>
    <button class="settings-link" aria-keyshortcuts="Control+," onclick={() => app.show('settings')}>
      <Settings size={16} />{t('设置', 'Settings')}
      {#if dailyUpdates.available || onboarding.instructions || onboarding.connection}
        <span class="unread-dot" role="img" aria-label={t('有待处理的设置', 'Settings need attention')}
        ></span>
      {/if}
      <kbd>Ctrl ,</kbd>
    </button>
  </footer>
</Sidebar>

<style>
  .heading :global(.modes) {
    margin-right: auto;
  }
  .heading .enabled {
    background: var(--hover);
    color: var(--ink);
  }
  .chat-filters,
  .search-status {
    margin: 0 14px 8px;
    display: grid;
    gap: 6px;
    color: var(--muted);
    font: 12px var(--sans);
    min-width: 0;
  }
  .chat-filters :is(input, select) {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 7px;
    padding: 4px 6px;
    font: inherit;
    color: var(--ink);
    min-width: 0;
    width: 100%;
  }
  .chat-filters label {
    display: grid;
    grid-template-columns: 46px 1fr;
    align-items: center;
  }
  .row-text {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }
  .row-text .ellipsis {
    display: block;
  }
  .main.matched {
    height: auto;
    min-height: var(--row-height);
    padding-top: 6px;
    align-items: start;
  }
  .session:has(.matched) {
    height: auto;
    padding-bottom: 6px;
  }
  .extra-hit {
    justify-content: start;
    text-align: left;
    width: 100%;
    padding: 2px var(--status-inset) 0 34px;
  }
  .session:has(.extra-hit) :is(.main, .extra-hit):is(:hover, :focus-visible) .snippet {
    color: var(--ink);
  }
  .snippet {
    display: flex;
    min-width: 0;
    font: 12px/17px var(--sans);
    color: var(--muted);
    white-space: pre;
  }
  .snippet > * {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Truncate context from the outside so the match survives narrow drawers. */
  .snippet .before {
    direction: rtl;
    max-width: 36%;
    flex: none;
  }
  .snippet .before bdi::after {
    /* Keep the trailing space next to the keyword when clipping from the left. */
    content: '\200e';
  }
  .snippet mark {
    flex: none;
    max-width: 64%;
  }
  mark {
    background: color-mix(in srgb, #e5ae2a 35%, transparent);
    color: inherit;
    border-radius: 2px;
  }
  .chat-tag {
    flex: none;
    max-width: 37%;
    font-size: 11px;
    color: var(--muted);
  }
  footer {
    margin: 0 11px;
    /* The list fade adds space above Settings. Keep the same total inset. */
    padding: 2px 0 6px;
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
  .heading,
  .items {
    --status-width: 24px;
    --action-inset: calc(var(--history-action-center) - 1px - var(--status-width) / 2);
  }
  .heading {
    font-size: 12px;
    justify-content: space-between;
    padding: 0 var(--action-inset) 7px 11px;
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
    height: var(--status-width);
    min-width: var(--status-width);
    color: var(--muted);
    font-size: 12px;
  }
  .items {
    --status-inset: calc(var(--action-inset) - var(--history-gutter));
    --edge: 18px;
    container-type: scroll-state;
  }
  /* The lower fade also provides the last row's inset. Keep sticky
     collapse controls above both fades and the scrollbar beside them. */
  .items::before,
  .items::after {
    content: '';
    display: block;
    position: sticky;
    z-index: 1;
    height: var(--edge);
    pointer-events: none;
    opacity: 0;
  }
  @media (prefers-reduced-motion: no-preference) {
    .items::before,
    .items::after {
      transition: opacity 120ms var(--ease-out);
    }
  }
  /* Cover the clip edge even at fractional display scales. */
  .items::before {
    top: -1px;
    margin-bottom: calc(-1 * var(--edge));
    background: linear-gradient(var(--history-bg) 2px, transparent);
  }
  .items::after {
    bottom: -1px;
    background: linear-gradient(to top, var(--history-bg) 2px, transparent);
  }
  @container scroll-state(scrollable: top) {
    .items::before {
      opacity: 1;
    }
  }
  @container scroll-state(scrollable: bottom) {
    .items::after {
      opacity: 1;
    }
  }
  .project-group {
    /* Headings and titles must stay legible as projects cross. */
    background: var(--history-bg);
    position: relative;
  }
  .project-group:global([data-insert])::before {
    content: '';
    position: absolute;
    z-index: 1;
    inset-inline: 9px;
    height: 2px;
    border-radius: 2px;
    background: var(--accent);
    pointer-events: none;
  }
  .project-group:global([data-insert='before'])::before {
    top: 0;
  }
  .project-group:global([data-insert='after'])::before {
    bottom: 0;
  }
  .folder:global([data-dragging]) {
    opacity: 0.55;
    cursor: grabbing;
  }
  .project .folder:global([data-dragging]) + .row-action {
    visibility: hidden;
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
    height: var(--status-width);
    color: var(--muted);
    opacity: 0;
    pointer-events: none;
  }
  .sidebar-row:is(:hover, :has(.row-action:focus-visible)) {
    .row-action {
      opacity: 1;
      pointer-events: auto;
    }
    /* Only the last project status shares the new-chat button's slot. */
    &.project .state:last-child {
      opacity: 0;
    }
    /* Make room for the button once. A snippet starts below the button, so
       its line breaks must not change on hover or keyboard focus. */
    &.session:has(.row-action) .main {
      &.matched .ellipsis,
      &:not(.matched) > :last-child:not(.state) {
        margin-right: var(--status-width);
      }
      &:not(.matched) > .state {
        margin-left: var(--status-width);
      }
    }
  }
  .session:has(.state) .row-action {
    right: calc(var(--status-inset) + var(--status-width));
  }
  .project {
    gap: 0;
    padding-right: var(--status-inset);
  }
  .folder {
    --indicator-width: 15px;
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
  .create,
  .folder .state:last-child {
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
  .flat :is(.main, .extra-hit),
  .pinned :is(.main, .extra-hit),
  .archive :is(.main, .extra-hit),
  .archive .more,
  .history-page > .more {
    padding-left: 10px;
  }
  /* Keep the active section's one collapse action within reach. Nested
     project results start below the projects control, never on top of it. */
  .more {
    scroll-margin-top: var(--group-top, 0px);
  }
  .more[aria-expanded='true'] {
    position: sticky;
    top: var(--group-top, 0px);
    z-index: 2;
    background: var(--history-bg);
    border-radius: 0;
  }
  .more[aria-expanded='true']:hover {
    color: var(--ink);
  }
  .history-page > .more[aria-expanded='true'] ~ .project-group {
    --group-top: var(--row-height);
  }
  .project,
  .session {
    scroll-margin-top: var(--group-top, 0px);
  }
  .more[aria-expanded='true'] ~ .session {
    scroll-margin-top: calc(var(--group-top, 0px) + var(--row-height));
  }
  .state {
    flex: none;
    min-width: var(--status-width);
    margin-left: auto;
    color: var(--subtle);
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
