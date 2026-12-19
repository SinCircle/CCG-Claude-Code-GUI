<script lang="ts">
  import { ChevronDown, Ellipsis } from 'lucide-svelte'
  import { liveAction, liveCaption, summarize, toolGlyph, toolName, writeTool } from './detail'
  import { previewCount, previewFile, previewTitle, writePreview } from './preview'
  import { toolMotion } from './toolMotion.svelte'
  import Progress from '../Progress.svelte'
  import Mark from '../Mark.svelte'
  import type { Group, Lang } from './feed'
  import Tool from './Tool.svelte'
  import ToolIcon from './ToolIcon.svelte'
  import Changes from './Changes.svelte'
  import PreviewFrame from './PreviewFrame.svelte'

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
  } = $props()
  const onlyThought = $derived(group.actions.every((a) => a.role === 'thought'))
  const last = $derived(group.actions[group.actions.length - 1])
  const current = $derived(live ? liveAction(group) : undefined)
  const previewItem = $derived(current ?? last)
  const preview = $derived(live && !status && !previewItem.error && writeTool(previewItem.name))
  const changes = $derived(preview && !open ? writePreview(previewItem, cwd) : undefined)
  const file = $derived(preview && open ? previewFile(previewItem, cwd) : changes?.file)
  const caption = $derived.by(() => {
    if (!live || status) return
    // A new diff must never sit under the previous file's name.
    if (preview && (file || open || changes?.lines.length))
      return { item: previewItem, label: previewTitle(previewItem, lang, file?.name) }
    return liveCaption(group, previewItem, lang, cwd)
  })
  const others = $derived(
    open ? group.actions.filter((a) => a.role !== 'thought' && (!preview || a !== previewItem)) : [],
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
      class:withCount={!!changes?.hidden}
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
      <span
        class="roll-window"
        class:empty={!label}
        use:toolMotion={() => (callId === undefined ? undefined : { id: callId, label, lang })}
      >
        <span class="roll-in">
          {#if file}
            <span class="label named">
              {label.slice(0, -file.name.length)}<span class="filename ellipsis" title={file.path}>
                <bdi>{file.name}</bdi>
              </span>
            </span>
          {:else}
            <span class="label ellipsis">{label}</span>
          {/if}
        </span>
      </span>
      {#if live && !embedded}<Progress standalone={!label} />{/if}
      <span class="arrow"><ChevronDown size={13} /></span>
      {#if changes?.hidden}
        <span class="line-count" title={previewCount(changes.hidden, lang)}>
          <span class="full">{previewCount(changes.hidden, lang)}</span>
          <span class="short">{changes.hidden}{lang === 'zh' ? ' 行' : ' more'}</span>
        </span>
      {/if}
    </button>
    <PreviewFrame visible={preview && (open || !!changes?.lines.length)}>
      {#if changes}
        <Changes item={previewItem} {lang} compact preview={changes} />
      {:else}
        <Tool {lang} {cwd} item={previewItem} preview />
      {/if}
    </PreviewFrame>
    {#if others.length}
      <div class="items">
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
  .roll-window {
    position: relative;
    min-width: 0;
    height: 22px;
    overflow: hidden;
    white-space: nowrap;
  }
  .roll-window.empty {
    margin-inline-end: -7px;
  }
  .roll-in,
  .roll-in > .ellipsis {
    display: block;
  }
  .roll-in,
  .roll-window :global(.roll-out) {
    height: 100%;
    line-height: 22px;
  }
  .roll-window :global(.roll-out) {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
  }
  .roll-window :global(.roll-out)::before {
    content: attr(data-label);
  }
  .roll-window:has(:global(.roll-out)) {
    --roll-fade: linear-gradient(to bottom, transparent, #000 23%, #000 77%, transparent);
    mask-image: var(--roll-fade);
  }
  .roll-window:global(.resizing) {
    mask-image:
      var(--roll-fade, linear-gradient(#000, #000)), linear-gradient(to left, transparent, #000 10px);
    mask-composite: intersect;
    mask-repeat: no-repeat;
  }
  .roll-window:global(.resizing) .ellipsis {
    text-overflow: clip;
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
