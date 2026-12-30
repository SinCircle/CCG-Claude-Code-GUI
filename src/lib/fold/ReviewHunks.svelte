<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import { ChevronDown, ChevronUp, FoldVertical, Quote, UnfoldVertical } from 'lucide-svelte'
  import { t } from '../session.svelte'
  import { fileLanguage } from '../syntax'
  import { characterDiff } from './characterDiff'
  import {
    reviewBlocks,
    reviewContext,
    reviewPageSize,
    type ReviewDiff,
    type ReviewFile,
    type ReviewGap,
    type ReviewLine,
  } from './review'
  import { reviewFragments, reviewTokens } from './reviewSyntax'
  import DiffText from './DiffText.svelte'

  let {
    file,
    diff,
    current = $bindable(0),
    wrap,
    onquote,
  }: {
    file: ReviewFile
    diff: ReviewDiff
    current?: number
    wrap: boolean
    onquote: (line: ReviewLine) => void
  } = $props()
  let limit = $state(reviewPageSize)
  let target = $state<number>()
  const lines = $derived(diff.lines)
  const blocks = $derived(reviewBlocks(lines, limit))
  const anchors = $derived(new Map(diff.changes.map(({ row }, i) => [lines[row], i])))
  const marks = $derived(characterDiff(lines, 0, Math.min(lines.length, limit)))
  const digits = $derived(
    Math.max(
      2,
      ...lines.map((line) => String(line.number + (line.kind === 'gap' ? line.count - 1 : 0)).length),
    ),
  )
  const shown = new SvelteMap<ReviewGap, ReturnType<typeof reviewContext>>()
  const batch = 40
  const foldLabel = $derived(t('收起上下文', 'Collapse context'))
  let body: HTMLDivElement
  type Colors = Awaited<ReturnType<typeof reviewTokens>>
  let before = $state.raw<Colors>()
  let after = $state.raw<Colors>()

  // A review can contain many files. Paint the plain diff immediately and
  // only request syntax tokens for sections approaching the viewport.
  onMount(() => {
    const language = fileLanguage(file.path)
    if (!language) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        if (file.before && lines.some((line) => line.kind === '-'))
          void reviewTokens(file.before, language).then((tokens) => (before = tokens))
        if (file.after) void reviewTokens(file.after, language).then((tokens) => (after = tokens))
      },
      { rootMargin: '240px' },
    )
    observer.observe(body)
    return () => observer.disconnect()
  })

  // While scrolling, follow the first visible change only after the selected
  // one leaves view. Several changes can be on screen at the same time.
  $effect(() => {
    if (diff.changes.length < 2) return
    const visible = new Set<number>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const i = Number((entry.target as HTMLElement).dataset.change)
          if (entry.isIntersecting) visible.add(i)
          else visible.delete(i)
        }
        if (visible.size && !visible.has(current)) {
          current = Math.min(...visible)
          target = undefined
        }
      },
      { root: body.closest('.review-body'), rootMargin: '-40px 0px 0px' },
    )
    // Reconnect when another page adds anchors.
    if (blocks.length)
      for (const anchor of body.querySelectorAll('[data-change]')) observer.observe(anchor)
    return () => observer.disconnect()
  })

  export async function jump(step: number) {
    const count = diff.changes.length
    const index = (current + step + count) % count
    const row = diff.changes[index].row
    if (row >= limit) limit = row + reviewPageSize
    target = current = index
    await tick()
    const anchor = body.querySelector<HTMLElement>('[data-change="' + index + '"]')
    const area = body.closest('.review-body')
    if (!anchor || !area) return
    const bounds = area.getBoundingClientRect()
    const top = anchor.getBoundingClientRect().top - bounds.top
    if (top < 46 || top + 48 > bounds.height) {
      area.scrollTop += top - Math.min(110, bounds.height / 2)
    }
    if (wrap) return
    const viewport = anchor.closest('.hunk')
    // An insertion may only have an inline highlight in the new line.
    // Keep the other hunks at their own horizontal scroll positions.
    let line: Element = anchor
    let mark = line.querySelector('mark')
    while (!mark && line.nextElementSibling?.matches('.add, .del')) {
      line = line.nextElementSibling
      mark = line.querySelector('mark')
    }
    if (viewport && mark) {
      const ink = mark.getBoundingClientRect()
      const start = anchor.querySelector('.gutter')!.getBoundingClientRect().right
      if (ink.left < start || ink.right > viewport.getBoundingClientRect().right)
        viewport.scrollLeft += ink.left - start - 28
    }
  }

  function quote(e: MouseEvent, line: ReviewLine) {
    const selection = window.getSelection()
    if (
      e.detail &&
      selection &&
      !selection.isCollapsed &&
      selection.containsNode(e.currentTarget as Node, true)
    )
      return
    onquote(line)
  }
</script>

{#snippet row(line: ReviewLine)}
  {@const removed = line.kind === '-'}
  {@const parts = reviewFragments(
    line.text,
    marks.get(line),
    (removed ? before : after)?.get(line.number),
  )}
  <button
    type="button"
    class="diff-line"
    data-change={anchors.get(line)}
    class:target={target !== undefined && anchors.get(line) === target}
    class:add={line.kind === '+'}
    class:del={removed}
    title={t('引用此行追问', 'Quote this line')}
    onclick={(event) => quote(event, line)}
  >
    <span class="gutter">
      <span class="num">{line.number}</span>
      <span class="sign">{removed ? '−' : line.kind}</span>
      <Quote size={12} />
    </span>
    <code>
      {#if parts}<DiffText {parts} {removed} />{:else}{line.text}{/if}
    </code>
  </button>
{/snippet}

<div class="hunks syntax" class:wrap bind:this={body} style:--digits={digits}>
  {#each blocks as block, i}
    {@const gap = block.gap}
    {@const previous = blocks[i - 1]?.gap}
    {@const context = gap && shown.get(gap)}
    {@const above = context?.above ?? []}
    {@const below = (previous && shown.get(previous)?.below) ?? []}
    {#if block.rows.length || above.length || below.length}
      <div class="hunk">
        <div class="rows">
          {#each below as entry}{@render row(entry)}{/each}
          {#each block.rows as line (line)}{@render row(line)}{/each}
          {#each above as entry}{@render row(entry)}{/each}
        </div>
      </div>
    {/if}
    {#if gap}
      {@const remaining = context?.remaining ?? gap.count}
      {@const Arrow = !remaining
        ? FoldVertical
        : gap.edge === 'start'
          ? ChevronUp
          : gap.edge === 'end'
            ? ChevronDown
            : UnfoldVertical}
      <div class="gap">
        <button
          type="button"
          class="reveal"
          title={remaining
            ? t(
                '展开附近的 ' + Math.min(batch, remaining) + ' 行',
                'Show ' + Math.min(batch, remaining) + ' nearby lines',
              )
            : foldLabel}
          onclick={() =>
            remaining
              ? shown.set(gap, reviewContext(gap, gap.count - remaining + batch))
              : shown.delete(gap)}
        >
          <span><Arrow size={14} /></span>
          {remaining
            ? t(
                remaining + ' 行未改动',
                remaining + (remaining === 1 ? ' unchanged line' : ' unchanged lines'),
              )
            : foldLabel}
        </button>
        {#if context && remaining}
          <button
            type="button"
            class="icon"
            title={foldLabel}
            aria-label={foldLabel}
            onclick={() => shown.delete(gap)}
          >
            <FoldVertical size={14} />
          </button>
        {/if}
      </div>
    {/if}
  {/each}
  {#if limit < lines.length}
    <button class="load-more" type="button" onclick={() => (limit += reviewPageSize)}>
      <ChevronDown size={14} />{t('继续查看改动', 'Show more changes')}
    </button>
  {/if}
</div>

<style>
  .hunks {
    --rail: calc(var(--digits) * 1ch + 36px);
    --row-height: 21px;
    padding-block: 6px;
    font: 12.5px/var(--row-height) var(--mono);
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }
  .hunk {
    overflow-x: auto;
    overscroll-behavior-x: contain;
  }
  /* Keep the native thumb draggable in the space between lines. Reserve
     and offset the same track even when a short hunk has no thumb. */
  @media (forced-colors: none) {
    .hunks:not(.wrap) .hunk {
      --track: 6px;
      position: relative;
      overflow-x: scroll;
      margin-bottom: calc(-1 * var(--track));
    }
    .hunk::-webkit-scrollbar {
      height: var(--track);
    }
    .hunk::-webkit-scrollbar-thumb {
      border-block-width: 1px 2px;
    }
  }
  .rows {
    min-width: 100%;
    width: max-content;
  }
  .wrap .rows {
    width: 100%;
  }
  .diff-line {
    --fill: var(--panel);
    --sign: var(--subtle);
    display: grid;
    grid-template-columns: var(--rail) minmax(0, 1fr);
    align-items: stretch;
    justify-content: stretch;
    gap: 0;
    width: 100%;
    min-height: var(--row-height);
    text-align: left;
    border-radius: 0;
    color: var(--ink);
    font: inherit;
    user-select: text;
    background: var(--fill);
    transition: none;
  }
  .diff-line.add {
    --sign: var(--green);
    --fill: color-mix(in srgb, var(--green) 10%, var(--panel));
  }
  .diff-line.del {
    --sign: var(--red);
    --fill: color-mix(in srgb, var(--red) 9%, var(--panel));
  }
  .diff-line:is(:hover, :focus-visible),
  .diff-line:is(:hover, :focus-visible) .gutter {
    background: color-mix(in srgb, var(--ink) 5%, var(--fill));
  }
  button:focus-visible {
    outline-offset: -2px;
  }
  .gutter {
    position: sticky;
    left: 0;
    display: grid;
    grid-template-columns: 1fr 21px;
    align-items: start;
    color: var(--sign);
    user-select: none;
    background: var(--fill);
    border-right: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
  }
  .num {
    text-align: right;
    font-size: 12px;
  }
  .target .num {
    background: color-mix(in srgb, light-dark(#ffc20a, #a57b09) 22%, var(--panel));
    color: light-dark(#775300, #f7d46c);
    border-radius: 4px;
  }
  .sign,
  .gutter :global(svg) {
    grid-area: 1/2;
    justify-self: center;
  }
  .gutter :global(svg) {
    margin-top: 4px;
    opacity: 0;
  }
  .diff-line:is(:hover, :focus-visible) .sign {
    opacity: 0;
  }
  .diff-line:is(:hover, :focus-visible) :global(svg) {
    opacity: 1;
  }
  code {
    padding: 0 13px 0 10px;
    min-width: 0;
    font: inherit;
    white-space: pre;
    tab-size: 4;
    cursor: text;
  }
  .wrap code {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .gap {
    display: flex;
    background: var(--panel);
    color: var(--subtle);
  }
  .gap button {
    height: var(--row-height);
    border-radius: 0;
  }
  .reveal {
    flex: 1;
    justify-content: flex-start;
    gap: 10px;
    font: var(--meta-font);
    line-height: var(--row-height);
    font-variant-numeric: tabular-nums;
  }
  .reveal span {
    display: grid;
    place-items: center;
    width: var(--rail);
    height: 100%;
    font: 12.5px/var(--row-height) var(--mono);
  }
  .reveal::after {
    content: '';
    flex: 1;
    height: 1px;
    margin-right: 14px;
    background: var(--line);
  }
  .load-more {
    width: 100%;
    color: var(--muted);
    font: var(--meta-font);
    padding: 5px;
    margin-top: 4px;
  }
  .gap button:hover {
    color: var(--ink);
    background: var(--hover);
  }
</style>
