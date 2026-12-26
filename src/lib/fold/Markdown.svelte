<script lang="ts">
  import type { Lang } from './feed'
  import { enhance } from './markdown'
  let {
    text,
    lang,
    streaming = false,
    cwd,
  }: {
    text: string
    lang: Lang
    streaming?: boolean
    cwd?: string
  } = $props()
</script>

<div class="prose" use:enhance={{ text, lang, streaming, cwd }}></div>

<style>
  .prose {
    color: inherit;
    font: var(--body);
    overflow-wrap: anywhere;
    min-width: 0;
    user-select: text;
  }
  /* Fade the soft ink into the sharp glyph. Custom highlights only affect
     paint, so wrapping, selections and link hit areas stay unchanged. */
  @media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
    :global(::highlight(ccg-prose-0)) {
      color: color-mix(in srgb, var(--ink) 7%, transparent);
      text-shadow: 0 0 3.7px color-mix(in srgb, var(--ink) 39%, transparent);
    }
    :global(::highlight(ccg-prose-1)) {
      color: color-mix(in srgb, var(--ink) 15%, transparent);
      text-shadow: 0 0 3.4px color-mix(in srgb, var(--ink) 44%, transparent);
    }
    :global(::highlight(ccg-prose-2)) {
      color: color-mix(in srgb, var(--ink) 25%, transparent);
      text-shadow: 0 0 3px color-mix(in srgb, var(--ink) 46%, transparent);
    }
    :global(::highlight(ccg-prose-3)) {
      color: color-mix(in srgb, var(--ink) 36%, transparent);
      text-shadow: 0 0 2.6px color-mix(in srgb, var(--ink) 46%, transparent);
    }
    :global(::highlight(ccg-prose-4)) {
      color: color-mix(in srgb, var(--ink) 49%, transparent);
      text-shadow: 0 0 2.25px color-mix(in srgb, var(--ink) 44%, transparent);
    }
    :global(::highlight(ccg-prose-5)) {
      color: color-mix(in srgb, var(--ink) 61%, transparent);
      text-shadow: 0 0 1.85px color-mix(in srgb, var(--ink) 40%, transparent);
    }
    :global(::highlight(ccg-prose-6)) {
      color: color-mix(in srgb, var(--ink) 72%, transparent);
      text-shadow: 0 0 1.5px color-mix(in srgb, var(--ink) 34%, transparent);
    }
    :global(::highlight(ccg-prose-7)) {
      color: color-mix(in srgb, var(--ink) 82%, transparent);
      text-shadow: 0 0 1.1px color-mix(in srgb, var(--ink) 26%, transparent);
    }
    :global(::highlight(ccg-prose-8)) {
      color: color-mix(in srgb, var(--ink) 90%, transparent);
      text-shadow: 0 0 0.8px color-mix(in srgb, var(--ink) 17%, transparent);
    }
    :global(::highlight(ccg-prose-9)) {
      color: color-mix(in srgb, var(--ink) 96%, transparent);
      text-shadow: 0 0 0.45px color-mix(in srgb, var(--ink) 9%, transparent);
    }
  }
  .prose :global(:is(p, ul, ol, blockquote, table)) {
    margin: 0.76em 0;
  }
  .prose :global(:is(ul, ol)) {
    padding-left: 1.48em;
  }
  .prose :global(li) {
    margin: 0.23em 0;
    padding-left: 0.21em;
  }
  .prose :global(li > :is(ul, ol)) {
    margin: 0.32em 0;
  }
  .prose :global(:is(h1, h2, h3, h4, h5, h6)) {
    font-weight: var(--heading-weight);
    line-height: 1.4;
    margin: 1.24em 0 0.45em;
    letter-spacing: -0.015em;
  }
  .prose :global(h1) {
    font-size: 1.42em;
  }
  .prose :global(h2) {
    font-size: 1.23em;
  }
  .prose :global(h3) {
    font-size: 1.07em;
  }
  .prose :global(:is(h4, h5, h6)) {
    font-size: 1em;
  }
  .prose :global(strong) {
    font-weight: 600;
  }
  .prose :global(.inline-image) {
    display: block;
    max-width: 100%;
    margin-top: 0.5em;
    border-radius: 10px;
    cursor: zoom-in;
  }
  .prose :global(.inline-image img) {
    display: block;
    max-width: 100%;
    max-height: min(42vh, 340px);
    border-radius: inherit;
  }
  .prose :global(blockquote) {
    color: var(--muted);
    border-left: 3px solid var(--line);
    padding: 0 0 0 1em;
  }
  .prose :global(hr) {
    border: 0;
    height: 1px;
    background: var(--line);
    margin: 1.36em 0;
  }
  .prose :global(table) {
    display: block;
    border-spacing: 0;
    overflow-x: auto;
    overflow-wrap: normal;
    font-size: 0.93em;
  }
  .prose :global(:is(th, td)) {
    padding: 0.48em 1.2em 0.48em 0;
    border-bottom: 1px solid var(--line);
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  .prose :global(:is(th, td):not([align])) {
    text-align: start;
  }
  .prose :global(tr > :last-child) {
    padding-right: 0;
  }
  /* Native table layout reads the intrinsic minimum from a block inside the
     cell. Keep short values whole, but cap the space a long value reserves. */
  .prose :global(.table-cell) {
    display: block;
    --reserve: clamp(7em, 18cqi, 12em);
    min-inline-size: calc-size(max-content, min(size, var(--reserve)));
  }
  .prose :global(.table-cell:has(> code:only-child)) {
    --reserve: 14em;
  }
  @supports not (min-inline-size: calc-size(max-content, size)) {
    .prose :global(tr > :first-child:nth-last-child(2)) {
      min-inline-size: 6.5em;
      text-wrap: balance;
    }
  }
  .prose :global(th) {
    font-weight: 600;
  }
  .prose :global(.tex-block) {
    display: block;
    overflow: auto hidden;
    margin: 0.72em 0;
    text-align: center;
  }
  .prose :global(.tex-block .katex-display) {
    margin: 0.4em 0;
  }
  .prose :global(.katex) {
    font-size: 1.09em;
  }
  .prose :global(code) {
    font: 0.88em/1.55 var(--mono);
  }
  /* Extend the tint without adding gaps between selectable characters. */
  .prose :global(code:not(pre code)) {
    margin-inline: -0.18em;
    padding: 0.1em 0.18em;
    border-radius: 4px;
    background: color-mix(in srgb, var(--ink) 6%, transparent);
  }
  .prose :global(pre) {
    overflow: auto;
    margin: 0;
    padding: 13px 15px;
    tab-size: 4;
    line-height: 1.4;
  }
  .prose :global(pre code) {
    font-size: 13px;
    padding: 0;
    background: none;
  }
  .prose :global(:is(.snippet, .preview-block)) {
    margin: 0.75em 0;
  }
  .prose :global(.preview-block > .snippet) {
    margin: 0;
  }
  .prose :global(.preview-block:has(.preview:not(.source)) > .snippet) {
    display: none;
  }
  .prose :global(.preview-block:has(.preview.source) > .snippet) {
    border-top: 0;
    border-start-start-radius: 0;
    border-start-end-radius: 0;
  }
  .prose :global(.snippet) {
    --snippet-inset: 13px;
    overflow: hidden;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: color-mix(in srgb, var(--hover) 55%, transparent);
  }
  .prose :global(.snippet-title) {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    padding: 2px 5px 2px var(--snippet-inset);
    background: var(--hover);
    font: var(--meta-font);
    color: var(--muted);
    user-select: none;
  }
  .prose :global(.snippet button) {
    font: inherit;
    color: inherit;
    padding: 3px 8px;
    cursor: pointer;
    background: none;
    border: 0;
    border-radius: 6px;
    flex: none;
  }
  .prose :global(.snippet button:hover) {
    background: var(--panel);
    color: var(--ink);
  }
  .prose :global(.snippet pre) {
    display: flex;
    align-items: flex-start;
    padding: 0;
    white-space: pre;
    font: 13px/20px var(--mono);
  }
  .prose :global(.snippet pre > *) {
    padding-block: 8px;
  }
  .prose :global(.code-lines) {
    color: var(--subtle);
    text-align: right;
    flex: none;
    padding-inline: var(--snippet-inset) 7px;
    user-select: none;
    pointer-events: none;
    font-variant-numeric: tabular-nums;
  }
  .prose :global(.snippet pre code) {
    display: block;
    min-width: 0;
    flex: 1;
    font: inherit;
    padding-inline: 3px var(--snippet-inset);
    overflow-x: auto;
    white-space: pre;
    overflow-wrap: normal;
  }
  @media (hover: hover) and (forced-colors: none) {
    .prose :global(.snippet:not(:hover) code::-webkit-scrollbar-thumb:horizontal) {
      background-color: transparent;
    }
  }
  .prose :global(> :first-child),
  .prose :global(:is(li, ul, ol, blockquote) > :first-child) {
    margin-top: 0;
  }
  .prose :global(> :last-child),
  .prose :global(:is(li, ul, ol, blockquote) > :last-child) {
    margin-bottom: 0;
  }
</style>
