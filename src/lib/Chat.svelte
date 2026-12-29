<script lang="ts">
  import { promptLabel } from './mentions'
  import { chatWidth, messageSize } from './appPreferences.svelte'
  import { onMount, tick } from 'svelte'
  import { ArrowDown, ChevronUp, ChevronDown, Search, X } from 'lucide-svelte'
  import { ui, t } from './session.svelte'
  import SearchProcess from './SearchProcess.svelte'
  const app = $derived(ui.app)
  let findIndex = $state(0)
  function moveMatch(by: number) {
    if (!app.find || !app.findCount) return
    app.find = {
      term: app.find.term,
      includeProcess: app.find.includeProcess,
      index: (findIndex + by + app.findCount) % app.findCount,
    }
  }
  function stopFind() {
    app.find = undefined
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({ preventScroll: true })
  }
  import ActivityBar from './ActivityBar.svelte'
  import Composer from './Composer.svelte'
  import { dockSwap, disclose, leaveStatus, surface } from './motion'
  let Approval = $state.raw<typeof import('./Approval.svelte').default>()
  let approvalError = $state('')
  const awaitingApproval = $derived(!!app.approvals.length)
  $effect(() => {
    if (!awaitingApproval || Approval) return
    let stale = false
    approvalError = ''
    import('./Approval.svelte').then(
      (view) => {
        if (!stale) Approval = view.default
      },
      (error) => {
        if (!stale) approvalError = String(error)
      },
    )
    return () => {
      stale = true
    }
  })
  import Recent from './Recent.svelte'
  const loadTimeline = () => import('./fold/Timeline.svelte')
  let timeline: ReturnType<typeof loadTimeline> | undefined
  const getTimeline = () => (timeline ??= loadTimeline())
  $effect(() => {
    if (app.busy && !timeline)
      void getTimeline().catch(() => {
        timeline = undefined
      })
  })
  import Progress from './Progress.svelte'
  let feed: HTMLElement, content: HTMLElement, pane: HTMLElement, dock: HTMLElement
  let pinned = $state(true)
  let lastTop = 0
  let fadedTop = $state(false)
  let fadedBottom = $state(false)
  function edges() {
    // A queued scroll can fire after a session switch has detached the feed.
    if (!feed) return
    const gap = feed.scrollHeight - feed.clientHeight - feed.scrollTop
    fadedTop = feed.scrollTop > 2
    fadedBottom = gap > 3
    // A queued scroll from bottom() can arrive after the next reflow.
    // Leave follow mode only if the reader actually moved up.
    if (!pinned || feed.scrollTop < lastTop) pinned = gap < 36
    lastTop = feed.scrollTop
  }
  const compacting = $derived(!awaitingApproval && !app.stopping && app.activity === 'compacting')
  const override = $derived(
    awaitingApproval
      ? t('等待你的选择', 'Waiting for you')
      : app.stopping
        ? t('正在停止…', 'Stopping…')
        : compacting
          ? t('正在压缩上下文…', 'Compacting…')
          : '',
  )
  const retrying = $derived(!override && app.status !== 'starting' && !!app.retry)
  const priority = $derived(override || (retrying ? app.retry : ''))
  const clock = $derived(
    app.busy && !priority && !app.foregroundCommand ? app.progress.clock : undefined,
  )
  const waiting = $derived($clock?.phase === 'waiting')
  // Claude emits short transitions between requesting, streaming and tools.
  // Keep one label across those frames. Priority messages bypass the delay.
  let stage = $state('requesting')
  $effect(() => {
    if (!app.busy) {
      stage = 'requesting'
      return
    }
    const next = app.activity || 'requesting'
    if (next === stage || next === 'compacting') return
    if (next === 'streaming' || next === 'responding') {
      stage = next
      return
    }
    const timer = window.setTimeout(() => {
      stage = next
    }, 120)
    return () => clearTimeout(timer)
  })
  // Only resize for swaps between composer and approval. Avoid
  // replaying an animation on each keystroke or question selection.
  const approvalId = $derived(Approval && app.approvals[0]?.request_id)
  let resizing: Animation | undefined
  $effect.pre(() => {
    void approvalId
    if (!dock?.isConnected) return
    const from = dock.getBoundingClientRect().height
    resizing?.cancel()
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let stale = false
    void tick().then(() => {
      if (stale || !dock?.isConnected) return
      const height = dock.getBoundingClientRect().height
      if (Math.abs(from - height) < 1) return
      resizing = dock.animate([{ height: from + 'px' }, { height: height + 'px' }], {
        duration: 210,
        easing: 'cubic-bezier(.22,.72,.2,1)',
      })
    })
    return () => {
      stale = true
    }
  })
  function bottom() {
    if (!feed) return
    pinned = true
    feed.scrollTop = feed.scrollHeight
    edges()
  }
  onMount(() => {
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === dock)
          feed.style.setProperty('--dock-height', entry.borderBoxSize[0].blockSize + 'px')
        if (entry.target === feed) pane.style.setProperty('--scroll-inset', feed.clientLeft + 'px')
      }
      if (pinned) bottom()
      else edges()
    })
    obs.observe(content)
    obs.observe(feed, { box: 'border-box' })
    obs.observe(dock)
    bottom()
    return () => obs.disconnect()
  })
  $effect(() => {
    void app.checkpoints.length
    void tick().then(bottom)
  })
  async function beginEdit(id: string) {
    app.beginEdit(id, feed.scrollTop)
    if (!app.editing) return
    await tick()
    bottom()
    const area = document.querySelector<HTMLTextAreaElement>('.composer textarea')
    area?.focus({ preventScroll: true })
    if (area) area.setSelectionRange(area.value.length, area.value.length)
  }
  async function cancelEdit() {
    if (!app.editing || app.rewindPending) return
    const { scrollTop } = app.editing
    pinned = false
    app.cancelEdit()
    await tick()
    if (!feed) return
    feed.scrollTop = scrollTop
    edges()
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({ preventScroll: true })
  }
  function editQueued(i: number) {
    const q = app.queue[i]
    const rest = app.queue.filter((_, j) => j !== i)
    if (app.draft.text || app.draft.files.length) rest.unshift($state.snapshot(app.draft))
    app.draft = q
    app.queue = rest
  }
</script>

<div
  class="surface"
  bind:this={pane}
  class:fadedTop
  inert={!!app.side && app.sideExpanded}
  style:--width={chatWidth.value + 'px'}
  style:--message-size={messageSize.value + 'px'}
>
  {#if app.find}
    <div class="find-chat" role="search">
      <Search size={14} />
      <input
        value={app.find.term}
        placeholder={t('查找当前会话', 'Find in chat')}
        aria-label={t('查找当前会话', 'Find in chat')}
        oninput={(e) =>
          (app.find = {
            term: e.currentTarget.value,
            index: 0,
            includeProcess: app.find?.includeProcess,
          })}
        onkeydown={(e) => {
          if (e.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            moveMatch(e.shiftKey ? -1 : 1)
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            stopFind()
          }
        }}
      />
      <span aria-live="polite">
        {app.findCount ? findIndex + 1 + ' / ' + app.findCount : app.find.term ? '0' : ''}
      </span>
      <SearchProcess
        enabled={!!app.find.includeProcess}
        toggle={() => {
          if (app.find)
            app.find = { term: app.find.term, index: 0, includeProcess: !app.find.includeProcess }
        }}
      />
      <button
        aria-label={t('上一条', 'Previous match')}
        disabled={!app.findCount}
        onclick={() => moveMatch(-1)}
      >
        <ChevronUp size={15} />
      </button>
      <button
        aria-label={t('下一条', 'Next match')}
        disabled={!app.findCount}
        onclick={() => moveMatch(1)}
      >
        <ChevronDown size={15} />
      </button>
      <button aria-label={t('关闭查找', 'Close search')} onclick={stopFind}><X size={15} /></button>
    </div>
  {/if}
  <div bind:this={feed} class="scroll" class:pinned class:fadedBottom onscroll={edges}>
    <div class="content" bind:this={content}>
      <!-- Replacing the first prompt can temporarily leave a started chat empty. -->
      {#if app.started || app.events.length > 0}
        <div class="thread">
          {#await getTimeline() then component}{@const Timeline = component.default}<Timeline
              cwd={app.cwd}
              find={app.find}
              bind:findCount={app.findCount}
              bind:findIndex
              shortcuts={!app.panel && !app.sideExpanded}
              oninspect={() => {
                pinned = false
                void tick().then(edges)
              }}
              onedit={beginEdit}
              onretry={app.hasFailedPrompt ? () => app.retryFailed() : undefined}
              retryDisabled={!app.canRetry}
              onsession={(id) => {
                const row =
                  app.sessions.find((s) => s.id === id) || app.allSessions.find((s) => s.id === id)
                if (row) void app.choose(row)
                else app.fail(t('未找到该会话', 'Session not found'))
              }}
              editing={app.editing?.id}
              events={app.events}
              waitingSteers={app.waitingSteers}
              queuedInputs={app.queuedInputs}
              runningCommands={app.runningCommands}
              lang={app.lang}
              busy={app.busy}
              status={priority}
              {retrying}
              {compacting}
            >
              {#snippet footer(goal)}<ActivityBar {goal} />{/snippet}
              {#snippet children(inGroup, reporting, ReplyStatus)}
                {@const showStatus =
                  !inGroup &&
                  ((app.busy && !app.approvals.length) ||
                    (app.connectingSend && app.status === 'starting'))}
                {#if showStatus}
                  <div class="status" class:reporting role="status" out:leaveStatus>
                    <ReplyStatus
                      stage={waiting ? 'waiting' : reporting ? 'reporting' : stage}
                      priority={app.status === 'starting'
                        ? t('正在连接 Claude Code…', 'Connecting to Claude Code…')
                        : priority}
                      {retrying}
                    >
                      {#snippet children(standalone)}<Progress
                          {standalone}
                          {waiting}
                          {compacting}
                        />{/snippet}
                    </ReplyStatus>
                  </div>
                {/if}
              {/snippet}
            </Timeline>
          {:catch e}<p>{String(e)}</p>{/await}
        </div>
      {:else}
        <div class="welcome" out:leaveStatus><Recent /></div>
        <ActivityBar />
      {/if}
    </div>
  </div>
  <div class="dock-rail">
    <div class="dock" bind:this={dock}>
      {#if !pinned}<button
          class="jump secondary"
          transition:surface={'hint'}
          aria-label={t('回到底部', 'Scroll to bottom')}
          onclick={bottom}
        >
          <ArrowDown size={16} />
        </button>{/if}
      {#if app.queue.length}
        <div class="queue-slot" transition:disclose>
          <div class="queue">
            {#each app.queue as p, i (p)}<div class="row" transition:disclose>
                <button class="edit" onclick={() => editQueued(i)}>
                  <span class="ellipsis">{promptLabel(p.text, p.files) || p.files[0]?.name}</span>
                </button><button
                  class="icon"
                  aria-label={t('移除', 'Remove')}
                  onclick={() => (app.queue = app.queue.filter((_, j) => i !== j))}
                >
                  <X size={14} />
                </button>
              </div>{/each}
          </div>
        </div>
      {/if}
      {#if awaitingApproval && Approval}
        {#key approvalId}
          <Approval req={app.approvals[0]} />
        {/key}
      {:else if awaitingApproval && approvalError}
        <div class="input-slot" transition:dockSwap>
          <p>{approvalError}</p>
          <button class="secondary" onclick={() => app.interrupt()}>{t('中断', 'Interrupt')}</button>
        </div>
      {:else}
        <div class="input-slot" transition:dockSwap><Composer oncancel={cancelEdit} /></div>
      {/if}
    </div>
  </div>
</div>

<style>
  .find-chat {
    display: flex;
    align-items: center;
    flex: none;
    height: 34px;
    gap: 4px;
    font: 12px var(--sans);
    color: var(--muted);
    background: var(--panel);
    border: 1px solid var(--line);
    padding: 4px 6px 4px 10px;
    border-radius: 11px;
    margin: 3px 16px 6px auto;
    width: min(calc(100% - 32px), 360px);
  }
  .find-chat input {
    flex: 1;
    min-width: 0;
    font: 13px var(--sans);
    color: var(--ink);
    border: none;
    background: none;
    outline: none;
  }
  .find-chat button {
    width: 23px;
    height: 23px;
    border-radius: 6px;
  }
  .find-chat button:hover {
    background: var(--hover);
  }
  .surface {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .scroll {
    position: relative;
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    overflow-x: hidden;
    overflow-y: auto;
    flex: 1;
    min-height: 0;
    overscroll-behavior: contain;
    scrollbar-gutter: stable both-edges;
    padding-bottom: var(--dock-height, 0px);
    scroll-padding-bottom: var(--dock-height, 0px);
  }
  .scroll.pinned {
    overflow-anchor: none;
  }
  /* Fade only the leading edge. Masking the entire feed on its first
     scroll can stall the compositor mid-send. Leave the scrollbar clear. */
  .surface.fadedTop::before {
    content: '';
    position: absolute;
    inset: 0 var(--scroll-inset, 0px) auto;
    height: min(44px, 8vh);
    z-index: 1;
    pointer-events: none;
    background: linear-gradient(var(--bg), transparent);
  }
  .surface.fadedTop:has(> .find-chat)::before {
    /* The search field and its margins sit above the transcript. */
    top: 43px;
  }
  /* Anchor the controls to the chat pane. Only the transcript scrolls,
     with its scrollbar extending alongside the whole input area. */
  .dock-rail {
    position: absolute;
    inset-inline: var(--scroll-inset, 0px);
    bottom: 0;
    z-index: 2;
    background: var(--bg);
  }
  .fadedBottom + .dock-rail::before {
    content: '';
    position: absolute;
    inset: auto 0 100%;
    height: min(88px, 13vh);
    background: linear-gradient(transparent, var(--bg));
    pointer-events: none;
  }
  .content,
  .dock {
    width: min(calc(100% - 2 * var(--gutter)), var(--width));
    margin: 0 auto;
  }
  .content {
    position: relative;
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
  }
  .welcome {
    display: flex;
    margin-block: auto;
  }
  /* Fade only the empty view inside this chat. Never hold a previous
     workspace and its input open while switching conversations. */
  .welcome:global([inert]) {
    position: absolute;
    inset: 0;
    margin: auto;
    height: fit-content;
    pointer-events: none;
  }
  /* Reserve the same trailing space with or without background activity.
     Only the disclosed rows change the height of a pinned transcript. */
  .content:has(> .thread) {
    --activity-inset: 4px;
    padding-bottom: 24px;
  }
  .thread {
    --body: 400 var(--message-size)/1.6 var(--sans);
    padding-top: 20px;
  }
  .thread > :global(.timeline) {
    padding-bottom: 12px;
  }
  .content:has(.status.reporting) {
    --activity-inset: 28px;
    padding-bottom: 0;
  }
  /* Fit the transient final status into the existing bottom space. Its
     removal should not move a pinned answer by a whole line. */
  .thread > :global(.timeline):has(.status.reporting) {
    padding-bottom: 6px;
  }
  .status.reporting {
    margin-top: -8px;
  }
  .dock {
    /* Keep the lower edge fixed throughout interrupted height changes. Only
       the queue and the scrollable review body need to reveal more content. */
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    --shelf-inset: 13px;
    container-type: inline-size;
    position: relative;
    --dock-bottom: clamp(9px, 2vh, 21px);
    padding: 5px 0 var(--dock-bottom);
  }
  .dock > :global(.input-slot[inert]),
  .dock > :global(section[inert]) {
    position: absolute;
    inset: auto 0 var(--dock-bottom);
    pointer-events: none;
  }
  .status {
    font: var(--fold-font);
    white-space: nowrap;
    color: var(--muted);
    min-height: 22px;
    display: flex;
    gap: 7px;
    align-items: center;
  }
  .input-slot {
    flex: none;
  }
  .queue-slot {
    min-height: 0;
    overflow: clip;
  }
  /* While the review grows, leave any existing queued rows fully visible. */
  .queue-slot:has(+ :global(section)) {
    flex: none;
  }
  .queue {
    max-height: 13vh;
    overflow-y: auto;
    overflow-x: hidden;
    padding-bottom: 8px;
    color: var(--muted);
    font-size: 13px;
  }
  .queue .row {
    /* Use the dock width so the queue scrollbar stays outside the highlight. */
    margin-left: var(--shelf-inset);
    width: calc(100cqw - 2 * var(--shelf-inset));
    padding-right: 4px;
    gap: 0;
    border-radius: 10px;
    transition: background-color 0.13s;
  }
  .queue .row:hover,
  .queue .row:focus-within {
    background: var(--hover);
    color: var(--ink);
  }
  .queue .row button {
    background: transparent;
    outline-offset: -2px;
  }
  .queue .row .icon:hover {
    color: var(--ink);
  }
  .edit {
    min-width: 0;
    flex: 1;
    justify-content: start;
    padding: 5px 5px 5px 15px;
  }
  .jump {
    position: absolute;
    top: -44px;
    left: 50%;
    transform: translateX(-50%);
    border-radius: 100% !important;
    padding: 8px !important;
    z-index: 2;
    box-shadow: var(--shadow);
  }
</style>
