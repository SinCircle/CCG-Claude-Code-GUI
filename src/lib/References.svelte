<script lang="ts">
  import { isReference, type MentionPart } from './mentions'
  import ReferenceIcon from './ReferenceIcon.svelte'
  import { openWebLink } from './webLink'

  let {
    parts,
    editor = false,
    lang,
    onsession,
  }: {
    parts: MentionPart[]
    editor?: boolean
    lang?: 'zh' | 'en'
    onsession?: (id: string) => void
  } = $props()
  let expanded = $state<number>()

  function activate(part: MentionPart) {
    if (part.quote) expanded = expanded === part.start ? undefined : part.start
    else if (part.sessionId) onsession?.(part.sessionId)
    // Image and file clicks bubble to the shared viewer and document handlers.
  }

  function open(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
    const link = event.currentTarget
    void openWebLink(event, link).catch(() => {
      link.title = lang === 'zh' ? '无法打开链接' : 'Unable to open link'
    })
  }
</script>

{#snippet content(part: MentionPart)}
  <span class="reference-label">
    <ReferenceIcon
      path={part.href ?? part.path}
      sessionId={part.sessionId}
      quote={!!part.quote}
      {editor}
    />{part.quote && expanded === part.start ? part.quote.text : part.label}
  </span>
{/snippet}

{#each parts as part}{#if isReference(part)}
    {@const title = part.quote
      ? part.quote.source + '\n' + part.quote.text
      : (part.href ?? part.path ?? part.label) + (part.suffix ?? '')}
    {@const quote = part.quote ? '' : undefined}
    {#if editor}<mark
        class="file-link"
        data-start={part.start}
        data-image={part.image}
        data-quote-ref={quote}
        {title}
      >
        {@render content(part)}
      </mark>{:else if part.href}<a
        class="file-link mention"
        href={part.href}
        rel="noreferrer noopener"
        {title}
        onclick={open}
        onauxclick={open}
      >
        {@render content(part)}
      </a>{:else}<button
        type="button"
        class="file-link mention"
        data-image={part.image}
        data-image-ref={part.image ? '' : undefined}
        data-session-ref={part.sessionId && onsession ? part.sessionId : undefined}
        data-file-path={part.sessionId && onsession ? undefined : part.path}
        data-file-line={part.line}
        data-quote-ref={quote}
        aria-expanded={part.quote ? expanded === part.start : undefined}
        {title}
        onclick={() => activate(part)}
      >
        {@render content(part)}
      </button>{/if}
  {:else}{part.label}{/if}{/each}

<style>
  mark {
    /* The textarea provides the visible text and caret. */
    color: var(--ink);
    -webkit-text-fill-color: transparent;
    background: transparent;
  }
  button[data-quote-ref][aria-expanded='true'] {
    white-space: pre-wrap;
  }
  button[data-image-ref] {
    cursor: zoom-in;
    /* Include the complete label when selecting from surrounding text.
       Presses on the label itself are handled by referenceDrags. */
    user-select: all;
  }
</style>
