<script lang="ts">
  import { timeMarkers } from '../appPreferences.svelte'
  import { mainShortcut } from '../composer-keys'
  import { mentions } from '../mentions'
  import { disclose, foldTargets, foldTurn, leaveStatus } from '../motion'
  import ImageStrip from '../ImageStrip.svelte'
  import References from '../References.svelte'
  import { tick, untrack, type Snippet } from 'svelte'
  import { ArrowLeftToLine, ChevronDown, ChevronRight, Pencil, UsersRound } from 'lucide-svelte'
  import FailureNotice from './FailureNotice.svelte'
  import type { Job } from '../jobs'
  import Activity from './Activity.svelte'
  import Tool from './Tool.svelte'
  import ReplyStatus from '../ReplyStatus.svelte'
  import type { ReplyStatusSource } from '../replyState.svelte'
  import Copy from './Copy.svelte'
  import Markdown from './Markdown.svelte'
  import { Feed, liveGroupFor, type Lang, type Row } from './feed'
  import { directTools, disclosureKeys, processLabel, reportingReply, type TimelineRow } from './turns'
  import { timeDividers, timeLabel } from './time'
  import { localScroll } from './localScroll'
  import { trackSteers } from './steerMotion'
  import { findInRows, hitIndex, type FindRequest } from '../chatLibrary'
  import { followHit } from './findMessage'
  import TurnReview from './TurnReview.svelte'

  let {
    events,
    find,
    findCount = $bindable(0),
    findIndex = $bindable(0),
    waitingSteers = [],
    queuedInputs,
    runningCommands = [],
    lang,
    busy,
    reply,
    embedded = false,
    shortcuts = true,
    cwd = '',
    oninspect,
    onsession,
    onedit,
    oninsert,
    onagent,
    onretry,
    retryDisabled = false,
    editing,
    footer,
  }: {
    events: any[]
    find?: FindRequest
    findCount?: number
    findIndex?: number
    waitingSteers?: readonly any[]
    queuedInputs?: ReadonlySet<string>
    runningCommands?: readonly Job[]
    lang: Lang
    busy: boolean
    reply?: ReplyStatusSource
    embedded?: boolean
    shortcuts?: boolean
    cwd?: string
    oninspect?: () => void
    onsession?: (id: string) => void
    onedit?: (uuid: string) => void
    oninsert?: (uuid: string) => void
    onagent?: (id: string) => void
    onretry?: () => void
    retryDisabled?: boolean
    editing?: string
    footer?: Snippet<[goal: string]>
  } = $props()
  const feed = new Feed(untrack(() => embedded))
  const { rows, goal, subtaskResults } = $derived.by(() => {
    const rows = feed.display(events, busy)
    return { rows, goal: feed.goal, subtaskResults: feed.subtaskResults }
  })
  const commands = $derived.by(() => {
    if (!runningCommands.length) return
    // Let display() index the latest calls before resolving task snapshots.
    void rows
    return feed.commandLinks(runningCommands)
  })
  const zh = $derived(lang === 'zh')
  function notice(text: string) {
    if (text === 'Interrupted') return zh ? '已中断' : 'Interrupted'
    if (text === 'compact_boundary') return zh ? '上下文已压缩' : 'Context compacted'
    if (zh && text === 'History preview · skipped incomplete or oversized records') {
      return '历史预览已跳过不完整或过大的记录。'
    }
    return text
  }
  let opened = $state.raw(new Set<number>())
  // The pre-effects below also run before bind:this has mounted the lane.
  let root = $state<HTMLElement>()!
  const term = $derived(find?.term.trim() || '')
  const includeProcess = $derived(!!find?.includeProcess)
  const results = $derived(term ? findInRows(rows, term, lang, includeProcess, busy) : [])
  const position = $derived(hitIndex(results, find))
  const hasResults = $derived(results.length > 0)
  $effect(() => {
    if (!embedded) {
      findCount = results.length
      findIndex = position
    }
  })
  // Reposition only for an explicit search action, not for every streamed token.
  $effect(() => {
    const request = find
    if (!request?.term.trim() || embedded || !hasResults) return
    return untrack(() => {
      const hit = results[position]
      oninspect?.()
      if (hit.row < start) omitted = Math.max(0, hit.row - 12)
      if (hit.outer != null || hit.tool) {
        const next = new Set(opened)
        if (hit.outer != null) next.add(hit.outer)
        if (hit.tool) next.add(hit.key)
        opened = next
      }
      return followHit(root, hit, request.term.trim())
    })
  })
  // Avoid parsing an entire archived project's Markdown on resume.
  // Freeze the cutoff as new events come in so reading older turns stays stable.
  let omitted = $state<number | undefined>()
  const start = $derived(omitted ?? Math.max(0, rows.length - 140))
  $effect(() => {
    if (omitted == null && rows.length) omitted = start
    else if (omitted && omitted >= rows.length) omitted = Math.max(0, rows.length - 140)
  })
  // Reuse the original rows and expanded groups when the user cancels an edit.
  const cut = $derived(
    editing ? rows.findIndex((row) => row.kind === 'user' && row.uuid === editing) : -1,
  )
  const displayed = $derived(cut < 0 ? rows.slice(start) : rows.slice(start, cut))
  // One keyed list keeps the same bubble, selection and attachment nodes
  // when the CLI starts a steer and the status moves to the other side.
  const waiting = $derived(waitingSteers.length ? new Feed().update(waitingSteers) : [])
  const entries = $derived([...displayed, ...(editing ? [] : subtaskResults), null, ...waiting])
  // Only measure the queue at the receipt boundary, never on token deltas.
  $effect.pre(() => {
    const next = waitingSteers
    if (!root || !untrack(() => busy && !editing && !embedded)) return
    const finish = trackSteers(root, next)
    if (finish) void tick().then(finish)
  })
  // Global outros can finish after a session switch. Capture the projection
  // now and only compute fold targets if a row actually leaves this lane.
  $effect.pre(() => {
    if (!root || embedded) return
    const snapshot = displayed
    const expanded = opened
    let keys: Set<number> | undefined
    foldTargets(root, () => {
      if (keys) return keys
      keys = new Set()
      for (const row of snapshot) {
        if (row.kind === 'process' && !expanded.has(row.key))
          for (const detail of row.rows) keys.add(detail.key)
      }
      return keys
    })
  })
  // Switching back to a busy chat mounts an existing reply. Only a new row
  // or its next copy-on-write update is incoming prose.
  const initialTail = untrack(() => rows.at(-1))
  // Prefer actual output over a CLI status that can still say requesting.
  const liveReply = $derived(
    !embedded && busy && !editing ? reportingReply(displayed.at(-1)) : undefined,
  )
  // An edit hides the tail. The last visible historical tool is never live.
  const liveGroup = $derived(liveGroupFor(rows, busy && !editing))
  const dividers = $derived(embedded ? undefined : timeDividers(rows, start, timeMarkers.value))
  let today = $state.raw(new Date())
  $effect(() => {
    if (embedded || timeMarkers.value === 'off') return
    let timer: number
    function refreshDate() {
      window.clearTimeout(timer)
      const now = new Date()
      today = now
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      timer = window.setTimeout(refreshDate, midnight.getTime() - now.getTime() + 50)
    }
    refreshDate()
    window.addEventListener('focus', refreshDate)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refreshDate)
    }
  })
  function showEarlier() {
    oninspect?.()
    omitted = Math.max(0, start - 140)
  }
  function toggle(key: number) {
    const next = new Set(opened)
    if (next.has(key)) next.delete(key)
    else {
      oninspect?.()
      next.add(key)
    }
    opened = next
  }
  function toggleAll(e: KeyboardEvent) {
    if (embedded) return
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.key.toLowerCase() !== 'o' ||
      !(e.ctrlKey || e.metaKey) ||
      e.shiftKey ||
      e.altKey
    )
      return
    if (!shortcuts || !mainShortcut(e)) {
      e.preventDefault()
      return
    }
    const keys = disclosureKeys(displayed)
    if (!keys.length) return
    e.preventDefault()
    const close = keys.every((key) => opened.has(key))
    if (!close) oninspect?.()
    opened = close ? new Set() : new Set(keys)
  }
</script>

<svelte:window onkeydown={toggleAll} />
{#snippet entry(row: Row, previous?: TimelineRow | null)}
  {#if row.kind === 'group'}
    <Activity
      group={row}
      commandTargets={commands}
      agentProgress={feed.agentProgress}
      {embedded}
      {cwd}
      {lang}
      {oninspect}
      live={row === liveGroup}
      status={row === liveGroup ? reply?.priority : undefined}
      open={opened.has(row.key)}
      toggle={() => toggle(row.key)}
    />
  {:else if row.kind === 'notice'}
    {#if row.subtask}
      {@const task = row.subtask}
      {@const status =
        task.status === 'stopped'
          ? zh
            ? '子代理已停止'
            : 'Subagent stopped'
          : task.status === 'failed'
            ? zh
              ? '子代理失败'
              : 'Subagent failed'
            : zh
              ? '子代理'
              : 'Subagent'}
      <button
        class="subtask"
        data-message={row.key}
        disabled={!task.id || !onagent}
        onclick={() => task.id && onagent?.(task.id)}
      >
        <UsersRound size={15} />
        <span class="ellipsis">{status} · {row.text}</span>
        {#if task.id && onagent}<ChevronRight size={14} />{/if}
      </button>
      {#if task.output}
        <div class="subtask-result" class:error={task.status === 'failed'}>
          <Markdown text={task.output} {lang} {cwd} />
        </div>
      {/if}
    {:else if row.error}
      {@const retry = row === rows.at(-1) && !editing && !busy ? onretry : undefined}
      <FailureNotice
        rowKey={row.key}
        {lang}
        text={row.text}
        kind={row.failure}
        onretry={retry}
        disabled={retryDisabled}
        worked={!!retry &&
          rows.findLastIndex((r) => r.kind === 'group' || r.kind === 'process') >
            rows.findLastIndex((r) => r.kind === 'user')}
      />
    {:else}
      <div class="notice" data-message={row.key} out:foldTurn|global={row.key}>
        {notice(row.text)}
      </div>
    {/if}
  {:else}
    {@const userText =
      row.kind === 'user' ? mentions(row.text, true, row.images?.length, row.imageNames) : undefined}
    {@const waitingId = row.kind === 'user' && row.steer && waiting.includes(row) ? row.uuid : undefined}
    <article
      data-message={row.key}
      data-waiting={waitingId}
      class:user={row.kind === 'user'}
      class:stacked={row.kind === 'user' && row.steer && previous?.kind === 'user'}
      class:answer={row.kind === 'assistant' && previous?.kind === 'process'}
      class:error={row.error}
      out:foldTurn|global={row.key}
    >
      {#if row.kind === 'user'}
        {#if row.images?.length}
          <ImageStrip files={row.images} names={row.imageNames} paths={row.imagePaths} {lang} />
        {/if}
        {#if row.text && userText}
          <div
            class="prompt"
            aria-busy={row.steer && row.uuid ? queuedInputs?.has(row.uuid) : undefined}
          >
            <References parts={userText.parts} {onsession} />
          </div>
        {/if}
      {:else}
        <Markdown text={row.text} {lang} {cwd} streaming={row === liveReply && row !== initialTail} />
      {/if}
      {#if row.text || (onedit && row.kind === 'user' && row.uuid) || (waitingId && oninsert)}
        <div class="actions">
          {#if waitingId && oninsert}
            {@const label = zh ? '立即插入' : 'Insert now'}
            <button
              class="insert"
              aria-label={label}
              title={waiting.length > 1
                ? zh
                  ? '立即插入所有等待中的消息'
                  : 'Insert all waiting messages now'
                : label}
              onclick={() => oninsert?.(waitingId)}
            >
              <ArrowLeftToLine size={15} />
            </button>
          {:else if onedit && row.kind === 'user' && row.uuid && !busy && !editing}
            <button
              class="edit-message"
              aria-label={zh ? '编辑消息' : 'Edit message'}
              title={zh ? '编辑消息' : 'Edit message'}
              onclick={() => onedit?.(row.uuid!)}
            >
              <Pencil size={14} />
            </button>
          {/if}
          {#if row.text}<Copy
              {lang}
              text={userText?.parts.map((part) => (part.quote ? part.raw : part.label)).join('') ??
                row.text}
            />{/if}
        </div>
      {/if}
    </article>
  {/if}
{/snippet}

<div class="timeline" bind:this={root} class:embedded>
  {#if start}
    <button type="button" class="earlier" onclick={showEarlier}>
      {zh ? '加载更早的消息' : 'Show earlier messages'}
    </button>
  {/if}
  {#each entries as row, i (row?.kind === 'user' && row.uuid ? row.uuid : (row?.key ?? 'status'))}
    {@const stamp = row?.kind === 'user' && !row.steer ? dividers?.get(row.key) : undefined}
    {#if stamp != null}
      {@const when = timeLabel(stamp, lang, today)}
      <time class="time-divider" datetime={when.iso}><span>{when.day}</span> {when.clock}</time>
    {/if}
    {#if !row}
      {#if !liveGroup && reply?.visible}
        <div class="status status-line" class:reporting={!!liveReply} role="status" out:leaveStatus>
          <ReplyStatus state={reply.current(!!liveReply)} progress />
        </div>
      {/if}
    {:else if row.kind === 'process'}
      {@const open = opened.has(row.key)}
      {@const label = processLabel(row.duration, lang)}
      <section class="process" in:foldTurn|global={row.rows}>
        <button
          type="button"
          class="summary fold-toggle"
          aria-expanded={open}
          aria-keyshortcuts="Control+O"
          title={label + ' · Ctrl+O'}
          onclick={() => toggle(row.key)}
        >
          <span class="label ellipsis">{label}</span>
          <span class="arrow"><ChevronDown size={13} /></span>
        </button>
        {#if !embedded}<TurnReview {row} {lang} {oninspect} />{/if}
        {#if open}
          {@const tools = directTools(row)}
          <div class="fold-body process-body" class:direct={!!tools} use:localScroll transition:disclose>
            {#if tools}
              {#each tools as item}
                <Tool {lang} {cwd} {item} {oninspect} command={commands?.get(item)} />
              {/each}
            {:else}
              <div class="process-rows">
                {#each row.rows as detail (detail.key)}
                  {@render entry(detail)}
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </section>
    {:else}
      {@render entry(row, entries[i - 1])}
    {/if}
  {/each}
</div>
{@render footer?.(goal)}

<style>
  .status.reporting {
    margin-top: -8px;
  }
  .timeline :global(.tool.find-target .tool-row) {
    background: color-mix(in srgb, #d8a42d 10%, transparent);
    border-radius: 6px;
  }
  :global(::highlight(ccg-message)) {
    background: color-mix(in srgb, #ecb52e 45%, transparent);
    color: inherit;
  }
  .timeline {
    display: flex;
    flex-direction: column;
    --turn-gap: 16px;
    gap: var(--turn-gap);
    width: 100%;
    color: var(--ink);
    min-width: 0;
  }
  .timeline.embedded {
    --turn-gap: 12px;
    padding-left: 12px;
    --body: 400 13.5px/1.6 var(--sans);
  }
  /* Only the outer disclosure scrolls. Keep the header above its viewport
     and let nested tool groups share the same scroll position. */
  .timeline > :global(section) {
    display: flex;
    flex-direction: column;
    min-width: 0;
    max-height: 50dvh;
  }
  .timeline > :global(section > .summary) {
    flex: none;
  }
  /* On narrow split panes keep the full duration above the review actions. */
  @container (width >= 320px) {
    .timeline > .process:has(> :global(.review-tools)) {
      display: grid;
      /* A long path inside the full-width process body must not size the header. */
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }
  }
  /* Only the execution summary is a disclosure. */
  .process > .summary:has(+ :global(.review-tools)) {
    align-self: start;
    gap: 0;
    padding-inline-end: 2px;
  }
  .process > .process-body {
    grid-column: 1/-1;
  }
  .timeline > :global(section > .fold-body) {
    /* Keep the overlay scrollbar's hit area outside the wrap and copy
       buttons without narrowing the command when the list starts scrolling. */
    margin-inline-end: -14px;
    padding-inline-end: 14px;
    overflow-x: hidden;
    overflow-y: auto;
    scrollbar-gutter: stable;
  }
  .timeline > :global(section > .fold-body.more-above) {
    --fold-top: 12px;
  }
  .timeline > :global(section > .fold-body.more-below) {
    --fold-bottom: 12px;
  }
  .timeline > :global(section > .fold-body:is(.more-above, .more-below)) {
    mask-image: linear-gradient(
      transparent,
      black var(--fold-top, 0px),
      black calc(100% - var(--fold-bottom, 0px)),
      transparent
    );
  }
  /* A keyed update can insert the report before the outgoing tools.
     Keep the answer below those rows without moving an existing summary. */
  .timeline:has(> :global([inert]:is(article, section, .notice)))
    > .process:not(:has(~ .process))
    ~ :global(:not([inert]:is(article, section, .notice))) {
    order: 1;
  }
  /* Space the new neighbours before the outgoing rows leave the DOM. */
  .answer:not([inert]) {
    margin-top: -4px;
  }
  .process-body:not(.direct) {
    /* Preserve the copy gutter inside the scrollable area. */
    margin-inline-start: -30px;
    padding-inline-start: 30px;
  }
  .process-rows,
  .process-body.direct {
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin: 12px 0 4px 4px;
    padding-left: 15px;
    border-left: 1px solid var(--line);
  }
  .process-body.direct {
    gap: 6px;
    /* Tool buttons extend 3px above and below their text line. */
    margin-block: 3px 0;
    padding-block: 3px;
    padding-left: 9px;
  }
  .time-divider {
    align-self: center;
    margin: 9px 0 3px;
    color: var(--activity);
    font: var(--ui-font);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    user-select: none;
  }
  .time-divider:first-child {
    margin-top: 0;
  }
  .time-divider span {
    color: var(--muted);
    font-weight: 500;
    margin-inline-end: 2px;
  }
  .embedded .user {
    max-width: 94%;
    margin-right: 20px;
  }
  .embedded .prompt {
    border-radius: 16px;
    padding: 8px 12px;
  }
  article {
    position: relative;
    min-width: 0;
    align-self: stretch;
    user-select: text;
  }
  .user {
    --action-size: 26px;
    --action-gap: 1px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    align-self: flex-end;
    max-width: min(78%, calc(100% - 30px));
    gap: 8px;
  }
  /* Use the timeline gap for both tools and answers. Only prompts in a
     stack sit closer together, independent of the main or side view. */
  .user + .user,
  .user.stacked {
    margin-top: calc(8px - var(--turn-gap));
  }
  @media (prefers-reduced-motion: no-preference) {
    .user.stacked {
      transition: margin-top 185ms var(--ease-out);
    }
  }
  /* Keep the article's hit area and the copy button still. The message
     slides one slot, including any attachments, without rewrapping. */
  .user:has(.insert):has(.prompt) {
    --insert-offset: calc(-1 * (var(--action-size) + var(--action-gap)));
  }
  .user:hover,
  .user:has(.actions :global(:focus-visible)) {
    --message-offset: var(--insert-offset, none);
    --reveal-delay: 50ms;
  }
  .user > :global(.strip) {
    translate: var(--message-offset, none);
    transition: translate 180ms var(--ease-out);
  }
  .prompt {
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    font: var(--body);
    border-radius: 22px;
    background: var(--hover);
    padding: 10px 16px;
    max-width: 100%;
    box-sizing: border-box;
    translate: var(--message-offset, none);
    transition:
      translate 180ms var(--ease-out),
      opacity 130ms var(--ease-out),
      box-shadow 130ms var(--ease-out);
  }
  .prompt[aria-busy='true'] {
    opacity: 0.68;
    box-shadow: inset 0 0 0 1px var(--line);
  }
  @media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
    .prompt[aria-busy='true'] {
      animation: queued 1.1s cubic-bezier(0.37, 0, 0.63, 1) infinite alternate;
    }
  }
  @keyframes queued {
    from {
      opacity: 0.82;
    }
    to {
      opacity: 0.54;
    }
  }
  .actions {
    position: absolute;
    z-index: 1;
    top: -2px;
    left: -30px;
    padding-right: 4px;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.13s;
  }
  .process-body .actions {
    /* Keep the copy control outside the inset and its vertical rule. */
    left: -50px;
    padding-right: 24px;
  }
  .user .actions {
    top: 8px;
    left: 100%;
    padding: 0 0 0 4px;
    display: flex;
    gap: var(--action-gap);
  }
  .user .actions:has(.edit-message) {
    /* Wrap the controls in the available gutter without moving the bubble. */
    width: max-content;
    max-width: max(var(--gutter), (100cqw - var(--width)) / 2);
    flex-wrap: wrap;
    top: min(30px, 50%);
    transform: translateY(-50%);
  }
  .user .actions:has(.insert) {
    left: calc(100% + var(--insert-offset, 0px));
    width: max-content;
    /* Don't catch a click on the text while the button is still hidden. */
    transition:
      opacity 90ms var(--ease-out),
      pointer-events 0s allow-discrete;
    transition-delay: var(--reveal-delay, 0s);
  }
  @media (hover: none) {
    .user {
      --message-offset: var(--insert-offset, none);
    }
    .user .actions:has(.insert) {
      pointer-events: auto;
      opacity: 1;
    }
  }
  .insert,
  .edit-message {
    width: var(--action-size);
    height: var(--action-size);
    color: var(--muted);
    border-radius: 6px;
  }
  article:hover .actions,
  .actions:has(:global(:focus-visible)) {
    pointer-events: auto;
    opacity: 1;
  }
  .notice {
    font: var(--fold-font);
    color: var(--muted);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .subtask {
    align-self: flex-start;
    max-width: 100%;
    color: var(--muted);
    font: var(--fold-font);
    gap: 7px;
  }
  .subtask:disabled {
    opacity: 1;
    cursor: default;
  }
  .subtask:enabled:hover {
    color: var(--ink);
  }
  .subtask-result {
    margin-top: calc(7px - var(--turn-gap));
    min-width: 0;
  }
  .error {
    color: var(--red);
  }
  .earlier {
    align-self: center;
    border: none;
    color: var(--muted);
    font: 13px/1.6 var(--sans);
    background: none;
    cursor: pointer;
    border-radius: 8px;
    padding: 5px 12px;
  }
  .earlier:hover {
    color: var(--ink);
    background: var(--hover);
  }
  @media (max-width: 620px) {
    .user {
      max-width: 80%;
    }
  }
</style>
