<script lang="ts">
  import { Check, Copy, X } from 'lucide-svelte'
  import { onDestroy, type Snippet } from 'svelte'
  import type { Lang } from './feed'

  let {
    text = '',
    lang,
    image,
    children,
  }: { lang: Lang; children?: Snippet } & (
    { text: string; image?: never } | { text?: never; image: () => Promise<void> }
  ) = $props()
  let status = $state<'copy' | 'ok' | 'failed'>('copy')
  let timer: ReturnType<typeof setTimeout>
  async function copy() {
    try {
      if (image) await image()
      else await navigator.clipboard.writeText(text)
      status = 'ok'
    } catch {
      status = 'failed'
    }
    clearTimeout(timer)
    timer = setTimeout(() => (status = 'copy'), 1600)
  }
  onDestroy(() => clearTimeout(timer))
  const label = $derived(
    status === 'ok'
      ? lang === 'zh'
        ? '已复制'
        : 'Copied'
      : status === 'failed'
        ? lang === 'zh'
          ? '复制失败'
          : 'Unable to copy'
        : image
          ? lang === 'zh'
            ? '复制为图片'
            : 'Copy as image'
          : lang === 'zh'
            ? '复制'
            : 'Copy',
  )
</script>

<button
  type="button"
  data-copy={image ? undefined : ''}
  data-copy-image={image ? '' : undefined}
  title={label}
  aria-label={label}
  onclick={copy}
>
  {#if status === 'ok'}
    <Check size={15} />
  {:else if status === 'failed'}
    <X size={15} />
  {:else if children}
    {@render children()}
  {:else}
    <Copy size={14} />
  {/if}
</button>

<style>
  button {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    color: var(--muted);
    border: none;
    border-radius: 6px;
    background: none;
    cursor: pointer;
  }
  button:hover {
    color: var(--ink);
    background: var(--hover);
  }
</style>
