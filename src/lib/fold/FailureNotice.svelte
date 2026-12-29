<script lang="ts">
  import { ChevronDown, CircleAlert, RotateCcw } from 'lucide-svelte'
  import { failureLabel, failureSummary } from '../turnFailure'
  import type { Lang } from './feed'
  import Copy from './Copy.svelte'

  let {
    text,
    rowKey,
    kind = '',
    lang,
    onretry,
    disabled = false,
    worked = false,
  }: {
    text: string
    rowKey?: number
    kind?: string
    lang: Lang
    onretry?: () => void
    disabled?: boolean
    worked?: boolean
  } = $props()
  const zh = $derived(lang === 'zh')
  const summary = $derived(failureSummary(text, kind, lang))
  let detail = $state<HTMLElement>()
  let overflows = $state(false)
  let expanded = $state(false)
  $effect(() => {
    const node = detail
    if (!node || expanded) return
    // The same message can fit two lines in chat but wrap in the side panel.
    const observer = new ResizeObserver(() => {
      overflows = node.scrollHeight > node.clientHeight + 1
    })
    observer.observe(node)
    return () => observer.disconnect()
  })
</script>

<div class="notice error" data-message={rowKey} data-copy-block>
  <div class="heading">
    <CircleAlert size={15} aria-hidden="true" />
    <div class="reason" role="status">
      <strong>{summary.title}</strong>
      {#if summary.status}<span class="status-code">HTTP {summary.status}</span>{/if}
    </div>
    {#if onretry}
      <button class="retry" type="button" {disabled} onclick={onretry}>
        <RotateCcw size={13} aria-hidden="true" />{zh ? '重试' : 'Retry'}
      </button>
    {/if}
    <span class="copy"><Copy {lang} text={text || failureLabel(kind, lang)} /></span>
  </div>
  <div class="body">
    {#if summary.detail}
      <div class="detail" bind:this={detail} class:clipped={!expanded}>{summary.detail}</div>
      {#if overflows || expanded}
        <button
          class="toggle fold-toggle"
          aria-expanded={expanded}
          onclick={() => (expanded = !expanded)}
        >
          {expanded ? (zh ? '收起' : 'Show less') : zh ? '展开详情' : 'Show details'}
          <span class="arrow"><ChevronDown size={13} aria-hidden="true" /></span>
        </button>
      {/if}
    {/if}
    {#if worked && onretry}
      <div>
        {zh
          ? '重试会重新发送原消息，已执行的操作不会撤销。'
          : 'Retry resends the original message. Completed actions will not be undone.'}
      </div>
    {/if}
  </div>
</div>

<style>
  .notice {
    position: relative;
    min-width: 0;
    font: var(--ui-font);
    color: var(--ink);
    user-select: text;
    overflow-wrap: anywhere;
  }
  .heading,
  .reason {
    display: flex;
    align-items: center;
  }
  .heading {
    gap: 7px;
  }
  .heading > :global(svg) {
    flex: none;
    color: var(--red);
  }
  .reason {
    min-width: 0;
    flex-wrap: wrap;
    gap: 0 9px;
  }
  strong {
    font: var(--fold-font);
    font-weight: 500;
  }
  .status-code {
    color: var(--muted);
    font: 12px/18px var(--mono);
    white-space: nowrap;
  }
  .retry {
    flex: none;
    color: var(--muted);
    padding: 2px 6px;
    border-radius: 6px;
    gap: 4px;
  }
  .retry:hover:enabled {
    color: var(--ink);
  }
  .copy {
    position: absolute;
    top: -2px;
    left: -30px;
    padding-right: 4px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.13s;
  }
  .notice:hover .copy,
  .copy:has(:global(:focus-visible)) {
    opacity: 1;
    pointer-events: auto;
  }
  @media (hover: none) {
    .copy {
      opacity: 1;
      pointer-events: auto;
    }
  }
  .body {
    margin-left: 22px;
    color: var(--muted);
  }
  .detail {
    white-space: pre-wrap;
  }
  .clipped {
    display: -webkit-box;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .toggle {
    font: var(--meta-font);
    margin: 3px 0 0 -4px;
    padding: 1px 4px;
  }
</style>
