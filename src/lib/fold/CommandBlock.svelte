<script lang="ts">
  import { Terminal } from 'lucide-svelte'
  import type { Lang } from './feed'
  import Copy from './Copy.svelte'
  import WrapToggle from './WrapToggle.svelte'

  let { command, lang, review = false }: { command: string; lang: Lang; review?: boolean } = $props()
  let wrap = $state(false)
</script>

<div class="command" class:review data-copy-block>
  {#if review}<Terminal size={15} />{/if}
  <pre dir="ltr" class:wrap>{command}</pre>
  <div class="controls">
    <WrapToggle {lang} bind:wrap />
    <Copy {lang} text={command} />
  </div>
</div>

<style>
  .command {
    display: flex;
    min-width: 0;
    align-items: flex-start;
    gap: 9px;
    color: var(--muted);
    background: color-mix(in srgb, var(--hover) 70%, transparent);
    padding: 4px 6px 4px 11px;
    border-radius: 9px;
    margin: 4px 0;
  }
  .review {
    background: var(--bg);
    padding: 8px 9px 8px 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    margin: 5px 0;
  }
  .command > :global(svg) {
    flex: none;
    margin-top: 5px;
  }
  pre {
    flex: 1;
    min-width: 0;
    max-height: var(--command-max-height, none);
    margin: 0;
    padding: 3px 0;
    color: var(--ink);
    font: 13px/1.55 var(--mono);
    user-select: text;
    tab-size: 4;
    overflow: auto;
    white-space: pre;
    overflow-wrap: normal;
  }
  pre.wrap {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .controls {
    display: flex;
    flex: none;
  }
</style>
