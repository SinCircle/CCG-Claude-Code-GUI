<script lang="ts">
  import DOMPurify from 'dompurify'
  import { marked } from 'marked'

  let { body }: { body: string } = $props()
  const notes = $derived(
    DOMPurify.sanitize(marked.parse(body, { async: false }), {
      ALLOWED_TAGS: ['ul', 'li', 'p', 'strong', 'em', 'code', 'h3'],
      ALLOWED_ATTR: [],
    }),
  )
</script>

<div class="notes">{@html notes}</div>

<style>
  .notes {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.65;
    user-select: text;
    overflow-wrap: anywhere;
  }
  .notes :global(ul) {
    padding-left: 1.25em;
    margin: 0;
  }
  .notes :global(li + li) {
    margin-top: 5px;
  }
  .notes :global(li::marker) {
    color: color-mix(in srgb, var(--muted) 65%, var(--panel));
  }
  .notes :global(h3) {
    font: inherit;
    font-weight: 550;
    color: var(--ink);
    margin: 12px 0 4px;
  }
  .notes :global(code) {
    font: 0.94em var(--mono);
  }
</style>
