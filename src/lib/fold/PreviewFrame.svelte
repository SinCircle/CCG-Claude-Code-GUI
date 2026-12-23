<script lang="ts">
  import { untrack, type Snippet } from 'svelte'
  import { ui } from '../session.svelte'
  import { cubicOut } from 'svelte/easing'

  let {
    children,
    visible,
    identity,
    local = false,
    compact = false,
  }: {
    children: Snippet
    visible: boolean
    identity?: string | number
    local?: boolean
    compact?: boolean
  } = $props()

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
    let swap: Animation | undefined
    let last = untrack(() => identity)
    $effect(() => {
      const next = identity
      if (!visible || next == null || next === last) return
      last = next
      if (
        ui.app.key !== owner ||
        document.hidden ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      )
        return
      // Keep the border and the diff background stable. Only move the new
      // file's lines, never replay this animation for individual tokens.
      swap?.cancel()
      const ink = sheet.querySelector('.lines') || sheet
      swap = ink.animate(
        [
          { opacity: 0.64, transform: 'translateY(4px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 230, easing: 'cubic-bezier(.2,.72,.22,1)' },
      )
    })
    const observer = new ResizeObserver(([entry]) => {
      // Pending replacements can reserve the last measured space without
      // reading layout or keeping an unrelated image on screen.
      viewport.style.setProperty('--preview-height', entry.contentRect.height + 'px')
    })
    const frame = viewport.closest('.preview-frame')!
    // A late response may still be growing the viewport when the user
    // collapses it. Start the reverse motion at the actual visible size.
    function freeze() {
      observer.disconnect()
      const height = viewport.getBoundingClientRect().height
      viewport.style.transition = 'none'
      viewport.style.setProperty('--preview-height', height + 'px')
    }
    function resume() {
      viewport.style.transition = ''
      observer.observe(sheet)
    }
    frame.addEventListener('outrostart', freeze)
    frame.addEventListener('introstart', resume)
    observer.observe(sheet)
    return {
      destroy: () => {
        observer.disconnect()
        frame.removeEventListener('outrostart', freeze)
        frame.removeEventListener('introstart', resume)
        swap?.cancel()
      },
    }
  }
</script>

{#snippet content()}
  <div class="clip">
    <div class="viewport" class:compact>
      <div class="sheet" use:measure>{@render children()}</div>
    </div>
  </div>
{/snippet}

{#if local}
  <!-- Closing the entire list must not wait for each detail to collapse. -->
  {#if visible}
    <div class="preview-frame" transition:reveal>{@render content()}</div>
  {/if}
{:else if visible}
  <div class="preview-frame" transition:reveal|global>{@render content()}</div>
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
  .viewport {
    height: var(--preview-height, auto);
  }
  .viewport.compact {
    --preview-height: var(--preview-from, 0px);
  }
  @media (prefers-reduced-motion: no-preference) {
    .viewport {
      transition: height 180ms cubic-bezier(0.22, 0.65, 0.24, 1);
    }
  }
</style>
