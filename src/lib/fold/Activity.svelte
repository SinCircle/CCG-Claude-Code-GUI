<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { ChevronDown, Ellipsis } from 'lucide-svelte'
  import {
    liveAction,
    liveCaption,
    summarize,
    toolGlyph,
    toolInput,
    toolName,
    writeTool,
  } from './detail'
  import { previewCount, previewTitle, readImageFile, writePreview } from './preview'
  import RollingText from './RollingText.svelte'
  import { alignCommandTime } from './toolMotion.svelte'
  import Elapsed from '../Elapsed.svelte'
  import { ui } from '../session.svelte'
  import type { ReplyState } from '../replyState.svelte'
  import { toolElapsed } from '../taskTime'
  import type { StreamProgress } from '../streamProgress'
  import Progress from '../Progress.svelte'
  import ActivityIcon from './ActivityIcon.svelte'
  import { toolRunning, type Action, type Group, type Lang } from './feed'
  import type { CommandTarget } from '../jobs'
  import Tool from './Tool.svelte'
  import Changes from './Changes.svelte'
  import PreviewFrame from './PreviewFrame.svelte'
  import { disclose, foldContent, foldTurn, resizeDisclosure, revealElapsed } from '../motion'
  import { localScroll } from './localScroll'

  let {
    group,
    commandTargets,
    agentProgress,
    lang,
    live,
    embedded = false,
    status,
    cwd,
    open,
    toggle,
    oninspect,
  }: {
    group: Group
    commandTargets?: ReadonlyMap<Action, CommandTarget>
    agentProgress?: StreamProgress
    lang: Lang
    live: boolean
    embedded?: boolean
    status?: ReplyState
    cwd: string
    open: boolean
    toggle: () => void
    oninspect?: () => void
  } = $props()
  let body = $state<HTMLDivElement>()
  let items = $state<HTMLDivElement>()
  let inspecting = $state(false)
  function inspectTool() {
    inspecting = true
    oninspect?.()
  }
  const onlyThought = $derived(group.actions.every((a) => a.role === 'thought'))
  const retrying = $derived(status?.kind === 'retry')
  const compacting = $derived(status?.kind === 'compacting')
  const last = $derived(group.actions[group.actions.length - 1])
  const current = $derived(live ? liveAction(group) : undefined)
  // A parallel call or a foreground command still owns the row. A background
  // command has its own indicator and must not mask the model's next step.
  const clock = $derived.by(() => {
    if (!live || status || (!onlyThought && !current?.done)) return
    const command = current && commandTargets?.get(current)
    if (command && !command.background) return
    if (embedded) return agentProgress?.clock
    if (!ui.app.foregroundCommand) return ui.app.progress.clock
  })
  const waiting = $derived($clock?.phase === 'waiting')
  // Silence alone never changes the last tool's identity.
  const destination = $derived(current ?? last)
  const eligible = $derived(live && !status && !destination.error)
  const image = $derived(eligible ? readImageFile(destination, cwd) : undefined)
  const incoming = $derived(
    eligible && writeTool(destination.name) ? writePreview(destination, cwd) : undefined,
  )
  const preview = $derived(!!image || !!incoming)

  // A compact preview keeps the same scrollport mounted. Measure the
  // visible box on both sides of a toggle, even when the list overflows.
  let resize: Animation | undefined
  $effect.pre(() => {
    const expanding = open
    const mounted = untrack(() => (preview ? body : undefined))
    if (!mounted && !expanding) return
    const from = mounted?.getBoundingClientRect().height
    resize?.cancel()
    // A preview's final height isn't known until the image loads. Hand the
    // current size to its observer instead of sliding to a placeholder.
    if (!expanding) {
      mounted?.style.setProperty('--preview-from', from + 'px')
      return
    }
    void tick().then(() => {
      if (!body?.isConnected || open !== expanding) return
      if (from != null && body === mounted) resize = resizeDisclosure(body, from)
      // Open at the newest row before the first paint.
      if (live) body.scrollTop = body.scrollHeight
    })
  })

  // A new tool_use starts with an empty JSON object. Keep the last complete
  // name and its matching lines together until the next diff can be painted.
  // Only bridge a short gap, never retain a preview beyond this live group.
  let previous = $state.raw<{ item: Action; data: ReturnType<typeof writePreview> }>()
  const gap = $derived(!!incoming && !incoming.lines.length && !destination.done)
  $effect(() => {
    if (gap) {
      const timer = window.setTimeout(() => {
        previous = undefined
      }, 360)
      return () => clearTimeout(timer)
    }
    previous = incoming?.lines.length ? { item: destination, data: incoming } : undefined
  })
  const held = $derived(gap ? previous : undefined)
  const previewItem = $derived(held?.item ?? destination)
  const changes = $derived(held?.data ?? incoming)
  const file = $derived(image ?? changes?.file)
  const caption = $derived.by(() => {
    if (!live || status) return
    // A new diff must never sit under the previous file's name.
    if (preview && (file || open || changes?.lines.length))
      return { item: previewItem, label: previewTitle(previewItem, lang, file?.name) }
    return liveCaption(group, previewItem, lang, cwd)
  })
  // Follow the visible call, including when a parallel tool takes back
  // the caption. Detached jobs have their own timer in the activity bar.
  const toolStarted = $derived.by(() => {
    const item = caption?.item
    if (!item || !toolRunning(item) || item.toolStarted == null || !caption?.label) return
    if (embedded && ui.app.approvals.some((req) => req.request.tool_use_id === item.toolUseId)) return
    const command = commandTargets?.get(item)
    if (command?.background ?? toolInput(item).run_in_background) return
    if (item.toolApproved) return item.toolStarted
    const task = command && ui.app.tasks[command.id]
    return Math.min(item.toolStarted, task?.started ?? Infinity)
  })
  const groupStarted = $derived(live && !status && !embedded ? group.toolsStarted : undefined)
  const toolProgress = $derived(
    toolStarted != null || groupStarted != null
      ? embedded
        ? agentProgress
        : ui.app.progress
      : undefined,
  )
  $effect(() => {
    return toolProgress?.followTool(toolStarted, groupStarted)
  })
  const toolClock = $derived(toolProgress?.clock)
  const toolTime = $derived(
    toolStarted != null && $toolClock ? toolElapsed(toolStarted, $toolClock.now) : '',
  )
  // Feed patches actions in their original slots. Keep the transition on the
  // each block so only newly appended rows animate in an already open list.
  const toolSlots = $derived(
    group.actions.flatMap((item, index) => (item.role === 'thought' ? [] : index)),
  )
  // Follow the visible caption, even when it bridges incomplete tool input.
  // Only this live header coasts. Completed detail rows stay still.
  const moving = $derived(live && (retrying || toolRunning(caption?.item)))
  const claude = $derived(onlyThought ? !retrying : compacting || $clock?.thinking)
  const coasting = $derived(!moving && !claude && caption?.item.role === 'tool' && !!caption.item.done)
  const glyph = $derived.by(() => {
    if (live && retrying) return 'Retry'
    if (caption) return toolGlyph(caption.item)
    if (current) return toolGlyph(current)
    const tools = group.actions.filter((a) => a.role === 'tool')
    if (tools.some((a) => a.name === 'Workflow')) return 'Workflow'
    const write = tools.find((a) => writeTool(a.name))
    if (write) return toolGlyph(write)
    const reads = tools.filter((a) => a.name === 'Read')
    if (reads.length) return reads.length > 1 ? 'Files' : toolGlyph(reads[0])
    return (
      tools.find((a) => a.name === 'Bash' || a.name === 'PowerShell')?.name ??
      tools[0]?.name ??
      last.name
    )
  })
  const callId = $derived(
    caption?.item.role === 'tool'
      ? caption.item.toolUseId || group.actions.lastIndexOf(caption.item)
      : undefined,
  )
  const label = $derived.by(() => {
    if (!live) return summarize(group.actions, lang).caption
    if (onlyThought && waiting) return ''
    return status?.label || caption?.label || ''
  })
</script>

{#snippet progress()}
  {#if live && (!embedded || (waiting && agentProgress))}
    <Progress {waiting} {agentProgress} {compacting} {groupStarted} standalone={!label} />
  {/if}
{/snippet}

{#snippet icon()}
  <span class="glyph">
    {#if !live && onlyThought}
      <Ellipsis size={15} />
    {:else}
      <ActivityIcon name={live && claude ? undefined : glyph} active={moving} {coasting} />
    {/if}
  </span>
{/snippet}

<section out:foldTurn|global={group.key}>
  {#if onlyThought}
    <div class="summary status-line" class:live>
      {@render icon()}
      {#if label}<span class="label ellipsis">{label}</span>{/if}
      {@render progress()}
    </div>
  {:else}
    <button
      type="button"
      class="summary status-line fold-toggle"
      class:live
      class:withCount={!open && !!changes?.hidden}
      onclick={toggle}
      aria-expanded={open}
      aria-keyshortcuts={embedded ? undefined : 'Control+O'}
      aria-label={label ? undefined : toolName(glyph, lang)}
      title={(file?.path || label || toolName(glyph, lang)) + (embedded ? '' : ' · Ctrl+O')}
    >
      {@render icon()}
      {#snippet named()}
        {#if file}
          <span class="label named">
            {label.slice(0, -file.name.length)}<span class="filename ellipsis" title={file.path}>
              <bdi>{file.name}</bdi>
            </span>
          </span>
        {/if}
      {/snippet}
      <RollingText {label} {lang} id={callId} children={file && !status ? named : undefined} />
      {#if toolTime}
        <span
          class="command-time"
          transition:revealElapsed
          use:alignCommandTime={label}
          aria-live="off"
          title={lang === 'zh' ? '已运行 ' + toolTime : 'Running for ' + toolTime}
        >
          <Elapsed value={toolTime} />
        </span>
      {/if}
      {@render progress()}
      <span class="arrow"><ChevronDown size={13} /></span>
      {#if !open && changes?.hidden}
        <span class="line-count" title={previewCount(changes.hidden, lang)}>
          <span class="full">{previewCount(changes.hidden, lang)}</span>
          <span class="short">{changes.hidden}{lang === 'zh' ? ' 行' : ' more'}</span>
        </span>
      {/if}
    </button>
    {#if open || preview}
      <div
        class="fold-body"
        bind:this={body}
        use:localScroll={{ list: items, follow: live && !inspecting }}
        in:disclose={!open}
        out:foldContent
      >
        {#if open}
          <div class="items" bind:this={items}>
            {#each toolSlots as slot (slot)}
              {@const item = group.actions[slot]}
              <div in:disclose onintrostart={() => (inspecting = false)}>
                <Tool
                  {lang}
                  {cwd}
                  {item}
                  oninspect={inspectTool}
                  command={commandTargets?.get(item)}
                  active={live && toolRunning(item)}
                />
              </div>
            {/each}
          </div>
        {:else}
          <PreviewFrame local compact visible={!!image || !!changes?.lines.length} identity={callId}>
            {#if image}
              {#key previewItem.toolUseId}
                <Tool {lang} {cwd} item={previewItem} imagePreview={image} />
              {/key}
            {:else if changes}
              <Changes item={previewItem} {lang} preview={changes} />
            {/if}
          </PreviewFrame>
        {/if}
      </div>
    {/if}
  {/if}
</section>

<style>
  section {
    min-width: 0;
  }
  button.withCount {
    width: calc(100% + 5px);
  }
  .command-time,
  .command-time ~ :global(.progress),
  .command-time ~ .arrow {
    translate: calc(var(--command-offset, 0px) * var(--clock-share, 1));
  }
  .command-time {
    --clock-gap: 0.5em;
    display: grid;
    overflow: clip;
    flex: none;
    /* The duration belongs to the visible tool label. */
    margin-inline-start: var(--clock-gap);
    white-space: pre;
    font-variant-numeric: tabular-nums;
  }
  /* Once the caption would shrink to just an ellipsis, keep both clocks
     readable. The full token count and unit stay in the progress tooltip. */
  @container (width < 370px) {
    button.summary.live {
      --status-gap: 4px;
    }
  }
  @container (300px <= width < 370px) {
    .command-time + :global(.progress) {
      --unit-share: calc(1 - var(--clock-share, 1));
    }
  }
  @container (width < 300px) {
    .command-time + :global(.progress) {
      --count-share: calc(1 - var(--clock-share, 1));
    }
  }
  .line-count {
    flex: none;
    margin-left: auto;
    font: 12px/22px var(--sans);
    font-variant-numeric: tabular-nums;
  }
  .short {
    display: none;
  }
  @container (max-width: 560px) {
    .full {
      display: none;
    }
    .short {
      display: inline;
    }
  }
  .named {
    display: flex;
    min-width: 0;
    white-space: pre;
  }
  .filename {
    direction: rtl;
    text-align: left;
  }
  @media (prefers-reduced-motion: no-preference) {
    .items {
      transition: opacity 185ms;
      @starting-style {
        opacity: 0;
      }
    }
  }
  .items:not(:empty) {
    border-inline-start: 1px solid var(--line);
    margin: 3px 0 0 3px;
  }
  .items > div {
    padding: 3px 0 3px 9px;
  }
</style>
