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

<span class="reference-icon" aria-hidden="true" data-slot={editor ? undefined : iconSpace}>
  {#if path && !sessionId && !quote}<FileIcon {path} size="1em" />{:else}<Icon
      size="1em"
      strokeWidth={1.6}
    />{/if}{editor ? iconSpace : ''}
</span>

<style>
  /* The same two figure spaces carry the underline beneath the glyph in
     every surface. Generated spaces stay out of copied message text. */
  .reference-icon {
    white-space: nowrap;
    pointer-events: none;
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
