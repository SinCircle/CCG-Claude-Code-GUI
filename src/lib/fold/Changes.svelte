<script lang="ts">
  import { changeLines } from './detail'
  import { characterDiff } from './characterDiff'
  import DiffText from './DiffText.svelte'
  import type { Action, Lang } from './feed'
  import { previewCount, type writePreview } from './preview'
  let {
    item,
    lang,
    preview,
  }: {
    item: Action
    lang: Lang
    preview?: ReturnType<typeof writePreview>
  } = $props()

  const compact = $derived(!!preview)
  const lines = $derived(preview?.lines ?? changeLines(item))
  let limit = $state(650)
  const shown = $derived(compact ? lines.slice(-7) : lines.slice(0, limit))
  const hidden = $derived(lines.length - shown.length)
  const marks = $derived(
    characterDiff(lines, compact ? hidden : 0, compact ? lines.length : shown.length),
  )
</script>

{#if shown.length}
  <div class="changes" class:compact>
    {#if !compact && item.writeTail?.dropped}<div class="more">
        {previewCount(item.writeTail.dropped, lang)}
      </div>{/if}
    <div class="lines">
      {#each shown as line}
        {@const parts = marks.get(line)}
        <div class={'line ' + line.kind}>
          <span>{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span>
          {#if parts}<code><DiffText {parts} removed={line.kind === 'del'} /></code>
          {:else}<code>{line.text || ' '}</code>{/if}
        </div>
      {/each}
    </div>
    {#if !compact && hidden > 0}
      <button type="button" class="more" onclick={() => (limit += 1000)}>
        {lang === 'zh' ? '继续查看，剩余 ' + hidden + ' 行' : 'Show more · ' + hidden + ' lines left'}
      </button>
    {/if}
  </div>
{/if}

<style>
  .changes {
    border: 1px solid var(--line);
    border-radius: 10px;
    overflow: auto;
    max-height: min(330px, 32vh);
    margin: 7px 0;
    font: 12.5px/1.6 var(--mono);
    background: var(--panel);
    color: var(--ink);
    user-select: text;
  }
  .lines {
    width: max-content;
    min-width: 100%;
  }
  .line {
    display: flex;
    align-items: baseline;
  }
  .line:first-child {
    padding-top: 3px;
  }
  .line:last-child {
    padding-bottom: 3px;
  }
  .line code {
    font: inherit;
    tab-size: 4;
    white-space: pre;
    padding-right: 12px;
  }
  .line span {
    width: 31px;
    flex: none;
    text-align: center;
    user-select: none;
  }
  .add {
    background: color-mix(in srgb, var(--green) 10%, transparent);
  }
  .del {
    background: color-mix(in srgb, var(--red) 10%, transparent);
  }
  .add span {
    color: var(--green);
  }
  .del span {
    color: var(--red);
  }
  .more {
    padding: 4px 11px;
  }
  .more {
    flex: none;
    color: var(--muted);
    font: 12px/1.54 var(--sans);
  }
  .compact {
    margin: 6px 0 0 5px;
    /* Already bounded to the newest seven lines. A second viewport cap
       clips the line being written in a short window. */
    max-height: none;
    overflow: clip;
  }
  .compact .lines {
    width: 100%;
  }
  .compact code {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
