<script module lang="ts">
  // SVG and generated spacing have no selectable characters. Mirror the
  // browser's range on the icons without altering selection or copied text.
  export function trackReferenceSelection() {
    let selected: Element[] = []
    function sync() {
      for (const icon of selected) icon.removeAttribute('data-selected')
      selected = []
      const selection = document.getSelection()
      if (!selection?.rangeCount || selection.isCollapsed) return
      const range = selection.getRangeAt(0)
      const root = range.commonAncestorContainer
      const selector = '.reference-icon[data-slot]'
      if (root instanceof Element) {
        selected = Array.from(root.querySelectorAll(selector)).filter((icon) =>
          range.intersectsNode(icon),
        )
      }
      // A drag starting at the first letter omits the preceding SVG from the range.
      if (range.startContainer instanceof Text && range.startOffset === 0) {
        const icon = range.startContainer.parentElement?.closest('.file-link')?.querySelector(selector)
        if (icon) {
          const prefix = range.cloneRange()
          prefix.collapse(true)
          prefix.setStartAfter(icon)
          if (!prefix.toString()) selected.push(icon)
        }
      }
      for (const icon of selected) icon.setAttribute('data-selected', '')
    }
    document.addEventListener('selectionchange', sync)
    return () => document.removeEventListener('selectionchange', sync)
  }
</script>

<script lang="ts">
  import FileIcon from './FileIcon.svelte'
  import MessageSquare from 'lucide-svelte/icons/message-square'
  import Image from 'lucide-svelte/icons/image'
  import Quote from 'lucide-svelte/icons/quote'
  import { iconSpace } from './mentions'

  let {
    path,
    sessionId,
    quote = false,
    editor = false,
  }: { path?: string; sessionId?: string; quote?: boolean; editor?: boolean } = $props()
  const Icon = $derived(quote ? Quote : sessionId ? MessageSquare : Image)
</script>

<span class="reference-prefix" aria-hidden="true">
  <span class="reference-icon" data-slot={editor ? undefined : iconSpace}>
    {#if path && !sessionId && !quote}<FileIcon {path} size="1em" />{:else}<Icon
        size="1em"
        strokeWidth={1.6}
      />{/if}{editor ? iconSpace : ''}
  </span>
</span>

<style>
  .reference-prefix {
    white-space: nowrap;
    pointer-events: none;
  }
  /* Keep opening punctuation and the first word with the icon. Generated
     word joiners stay out of selections and leave the rest of the URL wrappable. */
  :global(a.file-link) .reference-prefix::before,
  :global(a.file-link) .reference-prefix::after {
    content: '\2060';
  }
  /* Match the height of the native text selection and the editor's icon width. */
  .reference-icon[data-slot] {
    display: inline-block;
  }
  .reference-icon::after {
    content: attr(data-slot);
  }
  .reference-icon :global(svg) {
    /* Keep the SVG inline. An absolutely positioned SVG adds a line
       break to WebView2's innerText when a user copies a sentence. */
    --size: 0.94em;
    width: var(--size);
    height: var(--size);
    margin-inline-end: calc(-1 * var(--size));
    vertical-align: -0.08em;
    opacity: 0.8;
  }
</style>
