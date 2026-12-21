<script lang="ts">
  import { ChevronDown, Ellipsis } from 'lucide-svelte'
  import { liveAction, liveCaption, summarize, toolGlyph, toolName, writeTool } from './detail'
  import { previewCount, previewTitle, readImageFile, writePreview } from './preview'
  import RollingText from './RollingText.svelte'
  import Progress from '../Progress.svelte'
  import Mark from '../Mark.svelte'
  import type { Action, Group, Lang } from './feed'
  import Tool from './Tool.svelte'
  import ToolIcon from './ToolIcon.svelte'
  import Changes from './Changes.svelte'
  import PreviewFrame from './PreviewFrame.svelte'
  import { disclose } from '../motion'
  import type { FollowCaption } from '../activity'

  let {
    group,
    lang,
    live,
    embedded = false,
    status = '',
    retrying = false,
    compacting = false,
    cwd,
    open,
    toggle,
    oninspect,
    followCaption,
  }: {
    group: Group
    lang: Lang
    live: boolean
    embedded?: boolean
    status?: string
    retrying?: boolean
    compacting?: boolean
    cwd: string
    open: boolean
    toggle: () => void
    oninspect?: () => void
    followCaption?: FollowCaption
  } = $props()
  const onlyThought = $derived(group.actions.every((a) => a.role === 'thought'))
  const last = $derived(group.actions[group.actions.length - 1])
  const current = $derived(live ? liveAction(group) : undefined)
  const destination = $derived(current ?? last)
  const eligible = $derived(live && !status && !destination.error)
  const image = $derived(eligible ? readImageFile(destination, cwd) : undefined)
  const incoming = $derived(
    eligible && writeTool(destination.name) ? writePreview(destination, cwd) : undefined,
  )
  const preview = $derived(!!image || !!incoming)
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
  // Register once per live group. The footer reads the exact derived caption
  // (including a held label) directly, without mirroring each stream update.
  $effect.pre(() => {
    if (live && !embedded && followCaption) return followCaption(() => caption)
  })
  const others = $derived(
    open
      ? group.actions.filter(
          (a) =>
            a.role !== 'thought' &&
            (!preview ||
              (a !== destination &&
                a !== previewItem &&
                (!previewItem.toolUseId || a.toolUseId !== previewItem.toolUseId))),
        )
      : [],
  )
  // The group remains live between calls and while expanded. Its children
  // represent individual tools, which stop moving as soon as they finish.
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
    return status || caption?.label || ''
  })
</script>

<section>
  {#if onlyThought}
    <div class="summary" class:live>
      <span class="glyph">
        {#if live && retrying}<ToolIcon name="Retry" active />{:else if live}<Mark
            size={18}
            active
          />{:else}<Ellipsis size={15} />{/if}
      </span>
      <span class="label ellipsis">{label}</span>{#if live && !embedded}<Progress />{/if}
    </div>
  {:else}
    <button
      type="button"
      class="summary fold-toggle"
      class:live
      class:withCount={!open && !!changes?.hidden}
      onclick={toggle}
      aria-expanded={open}
      aria-keyshortcuts={embedded ? undefined : 'Control+O'}
      aria-label={label ? undefined : toolName(glyph, lang)}
      title={(file?.path || label || toolName(glyph, lang)) + (embedded ? '' : ' · Ctrl+O')}
    >
      <span class="glyph">
        {#if live && compacting}
          <Mark size={18} active />
        {:else}
          <ToolIcon name={glyph} active={live} />
        {/if}
      </span>
      {#snippet named()}
        {#if file}
          <span class="label named">
            {label.slice(0, -file.name.length)}<span class="filename ellipsis" title={file.path}>
              <bdi>{file.name}</bdi>
            </span>
          </span>
        {/if}
      {/snippet}
      <RollingText {label} {lang} id={callId} children={file ? named : undefined} />
      {#if live && !embedded}<Progress standalone={!label} />{/if}
      <span class="arrow"><ChevronDown size={13} /></span>
      {#if !open && changes?.hidden}
        <span class="line-count" title={previewCount(changes.hidden, lang)}>
          <span class="full">{previewCount(changes.hidden, lang)}</span>
          <span class="short">{changes.hidden}{lang === 'zh' ? ' 行' : ' more'}</span>
        </span>
      {/if}
    </button>
    <PreviewFrame visible={preview && (open || !!image || !!changes?.lines.length)} identity={callId}>
      {#if image}
        <Tool {lang} {cwd} item={previewItem} imagePreview={image} compact={!open} />
      {:else if changes && !open}
        <Changes item={previewItem} {lang} compact preview={changes} />
      {:else}
        <Tool {lang} {cwd} item={previewItem} preview={changes} />
      {/if}
    </PreviewFrame>
    {#if others.length}
      <div class="items" transition:disclose>
        {#each others as item}
          <Tool
            {lang}
            {cwd}
            {item}
            {oninspect}
            active={live && item.role === 'tool' && !item.done && !item.error}
          />
        {/each}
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
  .glyph {
    display: grid;
    place-items: center;
    width: 18px;
    height: 22px;
    flex: none;
  }
  .items {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border-inline-start: 1px solid var(--line);
    margin: 6px 0 2px 3px;
    padding-inline-start: 9px;
  }
</style>
