<script lang="ts">
  import { promptLabel } from './mentions'
  import { onMount, tick } from 'svelte'
  import { ArrowDown, X } from 'lucide-svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import ActivityBar from './ActivityBar.svelte'
  import Composer from './Composer.svelte'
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
  let feed: HTMLElement, content: HTMLElement
  let pinned = $state(true)
  let fadedTop = $state(false)
  let fadedBottom = $state(false)
  function edges() {
    // A queued scroll can fire after a session switch has detached the feed.
    if (!feed) return
    const gap = feed.scrollHeight - feed.clientHeight - feed.scrollTop
    fadedTop = feed.scrollTop > 2
    fadedBottom = gap > 3
    pinned = gap < 36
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
  function activity(status: string) {
    if (status === 'requesting') return t('正在思考…', 'Thinking…')
    if (status === 'reporting') return t('正在汇报…', 'Reporting…')
    if (status === 'streaming' || status === 'responding') return t('正在回复…', 'Responding…')
    if (status === 'tool_use' || status === 'tool_running') return ''
    return t('正在等待回复…', 'Waiting for a reply…')
  }
  function bottom() {
    if (!feed) return
    pinned = true
    feed.scrollTop = feed.scrollHeight
    edges()
  }
  onMount(() => {
    const obs = new ResizeObserver(() => {
      if (pinned) bottom()
      else edges()
    })
    obs.observe(content)
    obs.observe(feed)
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

<div class="surface" inert={!!app.side && app.sideExpanded}>
  <div bind:this={feed} class="scroll" class:fadedTop class:fadedBottom onscroll={edges}>
    <div class="content" bind:this={content}>
      {#if app.events.length > 0}
        <div class="thread">
          {#await getTimeline() then component}{@const Timeline = component.default}<Timeline
              cwd={app.cwd}
              oninspect={() => {
                pinned = false
                void tick().then(edges)
              }}
              onedit={beginEdit}
              editing={app.editing?.id}
              events={app.events}
              lang={app.lang}
              busy={app.busy}
              status={priority}
              {retrying}
              {compacting}
            >
              {#snippet children(inGroup, reporting, statusIcon)}
                {@const showStatus =
                  !inGroup &&
                  ((app.busy && !app.approvals.length) ||
                    (app.connectingSend && app.status === 'starting'))}
                {#if showStatus}
                  {@const statusText =
                    app.status === 'starting'
                      ? t('正在连接 Claude Code…', 'Connecting to Claude Code…')
                      : priority || activity(reporting ? 'reporting' : stage)}
                  <div class="status" class:reporting={reporting && !priority} role="status">
                    <span class="status-icon">{@render statusIcon()}</span>
                    {#if statusText}<span class="ellipsis" title={priority || undefined}>
                        {statusText}
                      </span>{/if}<Progress standalone={!statusText} />
                  </div>
                {/if}
              {/snippet}
            </Timeline>
          {:catch e}<p>{String(e)}</p>{/await}
        </div>
      {:else}<Recent />{/if}
    </div>
  </div>
  <div class="dock">
    {#if !pinned}<button
        class="jump secondary"
        aria-label={t('回到底部', 'Scroll to bottom')}
        onclick={bottom}
      >
        <ArrowDown size={16} />
      </button>{/if}
    {#if app.queue.length}
      <div class="queue">
        {#each app.queue as p, i}<div class="row">
            <button class="edit" onclick={() => editQueued(i)}>
              <span class="ellipsis">{promptLabel(p.text, app.lang) || p.files[0]?.name}</span>
            </button><button
              class="icon"
              aria-label={t('移除', 'Remove')}
              onclick={() => (app.queue = app.queue.filter((_, j) => i !== j))}
            >
              <X size={14} />
            </button>
          </div>{/each}
      </div>
    {/if}
    {#if awaitingApproval && Approval}
      <div class="review-activity"><ActivityBar /></div>
      {#key app.approvals[0].request_id}
        <Approval req={app.approvals[0]} />
      {/key}
    {:else if awaitingApproval && approvalError}
      <p>{approvalError}</p>
      <button class="secondary" onclick={() => app.interrupt()}>{t('中断', 'Interrupt')}</button>
    {:else}
      <div inert={awaitingApproval}><Composer oncancel={cancelEdit} /></div>
    {/if}
  </div>
</div>

<style>
  .surface {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .scroll {
    container-type: inline-size;
    overflow: auto;
    flex: 1;
    min-height: 0;
    overscroll-behavior: contain;
    scrollbar-gutter: stable both-edges;
    --fade-start: 0px;
    --fade-end: 0px;
    mask-image: linear-gradient(
      to bottom,
      transparent 0,
      #0004 calc(var(--fade-start) * 0.25),
      #000c calc(var(--fade-start) * 0.67),
      #000 var(--fade-start),
      #000 calc(100% - var(--fade-end)),
      #000d calc(100% - var(--fade-end) * 0.7),
      #0005 calc(100% - var(--fade-end) * 0.3),
      transparent 100%
    );
  }
  .scroll.fadedTop {
    --fade-start: min(44px, 8vh);
  }
  .scroll.fadedBottom {
    --fade-end: min(88px, 13vh);
  }
  .content,
  .dock {
    width: min(calc(100% - 2 * var(--gutter)), var(--width));
    margin: 0 auto;
  }
  .content {
    min-height: 100%;
    display: flex;
    flex-direction: column;
  }
  .thread {
    padding: 20px 0 36px;
  }
  /* Fit the transient final status into the existing bottom space. Its
     removal should not move a pinned answer by a whole line. */
  .thread:has(.status.reporting) {
    padding-bottom: 6px;
  }
  .status.reporting {
    margin-top: -8px;
  }
  .dock {
    --shelf-inset: 13px;
    container-type: inline-size;
    position: relative;
    padding: 5px 0 clamp(9px, 2vh, 21px);
    flex-shrink: 0;
  }
  .review-activity:has(:global(.activity-bar)) {
    display: flex;
    margin: 0 var(--shelf-inset) 4px;
  }
  .status-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 18px;
  }
  .status {
    font: 400 13.5px/22px var(--sans);
    white-space: nowrap;
    color: var(--muted);
    min-height: 22px;
    display: flex;
    gap: 7px;
    align-items: center;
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
