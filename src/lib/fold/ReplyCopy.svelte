<script lang="ts">
  import { copyReplyImage } from '../context-menu'
  import Copy from './Copy.svelte'
  import type { Lang } from './feed'
  import { replyImage } from './replyImage'

  let { text, lang }: { text: string; lang: Lang } = $props()
  let controls: HTMLDivElement
  function copyReply() {
    const prose = controls.parentElement?.querySelector<HTMLElement>(':scope > .prose')
    if (!prose) throw new Error('Reply unavailable')
    return copyReplyImage(replyImage(prose))
  }
</script>

<div class="reply-copy message-actions" bind:this={controls}>
  <Copy {text} {lang} />
  <Copy {lang} image={copyReply}>
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2" />
      <rect x="7" y="7" width="15" height="15" rx="2" />
      <circle cx="11.5" cy="11.5" r="1.5" fill="currentColor" stroke="none" />
      <path d="m9.5 22 7.2-7.2a2 2 0 0 1 2.8 0l2.5 2.5" />
    </svg>
  </Copy>
</div>

<style>
  .reply-copy {
    font: var(--body);
    top: calc((1lh - var(--message-button)) / 2);
    right: 100%;
    padding-right: var(--reply-gutter, var(--message-inset));
  }
</style>
