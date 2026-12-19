<script lang="ts">
  import { untrack, type Snippet } from 'svelte'
  import { ui } from '../session.svelte'
  import { cubicOut } from 'svelte/easing'

  let { children, visible }: { children: Snippet; visible: boolean } = $props()

  const owner = untrack(() => ui.app.key)

  // Clip the viewport, never scale the code. A fractional grid row follows
  // the current height even if a chunk arrives halfway through the reveal.
  function reveal(_node: HTMLElement) {
    if (
      ui.app.key !== owner ||
      document.hidden ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return { duration: 0 }
    return {
      duration: 220,
      easing: cubicOut,
      css: (t: number) =>
        'grid-template-rows:' + t + 'fr;opacity:' + t + ';transform:translateY(' + (t - 1) * 4 + 'px)',
    }
  }

  // Observe the unbounded sheet, not the animated viewport. Repeated token
  // deltas on the same line never start (or restart) a height transition.
  function measure(sheet: HTMLElement) {
    const viewport = sheet.parentElement!
    const observer = new ResizeObserver(([entry]) => {
      viewport.style.height = entry.contentRect.height + 'px'
    })
    observer.observe(sheet)
    return { destroy: () => observer.disconnect() }
  }
</script>

{#if visible}
  <div class="preview-frame" transition:reveal|global>
    <div class="clip">
      <div class="viewport">
        <div class="sheet" use:measure>{@render children()}</div>
      </div>
    </div>
  </div>
{/if}

<style>
  .preview-frame {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 1fr;
  }
  .clip,
  .viewport {
    min-height: 0;
    overflow: clip;
  }
  .sheet {
    display: flow-root;
  }
  @media (prefers-reduced-motion: no-preference) {
    .viewport {
      transition: height 180ms cubic-bezier(0.22, 0.65, 0.24, 1);
    }
  }
</style>
