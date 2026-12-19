<script lang="ts">
  import { X } from 'lucide-svelte'
  import type { Attachment, Lang } from './claude'

  let {
    files,
    lang,
    onremove,
  }: { files: (Attachment | string)[]; lang: Lang; onremove?: (n: number) => void } = $props()
  const zh = $derived(lang === 'zh')
</script>

<div class:previews={!!onremove} class:images={!onremove}>
  {#each files as file, i}
    {@const label = (zh ? '图片 ' : 'Image ') + (i + 1)}
    <div class="file" data-image={i + 1}>
      <button
        class="thumb"
        type="button"
        data-zoomable
        aria-label={(zh ? '放大图片 ' : 'Enlarge image ') + (i + 1)}
        title={typeof file === 'string' ? label : file.path || file.name}
      >
        <img
          src={typeof file === 'string' ? file : file.data}
          loading={onremove ? 'eager' : 'lazy'}
          alt={label}
        />
        <span class="number" aria-hidden="true">{i + 1}</span>
      </button>
      {#if onremove}
        <button
          class="remove"
          type="button"
          aria-label={(zh ? '移除图片 ' : 'Remove image ') + (i + 1)}
          onclick={() => onremove?.(i + 1)}
        >
          <X size={13} />
        </button>
      {/if}
    </div>
  {/each}
</div>

<style>
  .previews,
  .images {
    display: flex;
    gap: 8px;
    max-width: 100%;
  }
  .previews {
    margin: 0 5px 11px;
    overflow-x: auto;
  }
  .images {
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .file {
    flex: none;
    position: relative;
    max-width: 100%;
  }
  .thumb {
    display: block;
    position: relative;
    overflow: hidden;
    max-width: 100%;
    background: var(--hover);
    border-radius: 10px;
    cursor: zoom-in;
    outline-offset: -2px;
  }
  .thumb::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    border: 1px solid var(--line);
  }
  img {
    display: block;
    height: clamp(64px, 11vh, 84px);
    width: auto;
    min-width: 68px;
    max-width: min(144px, 100%);
    object-fit: cover;
  }
  .images img {
    height: clamp(80px, 14vh, 110px);
    max-width: min(184px, 100%);
  }
  .number,
  .remove {
    position: absolute;
    display: grid;
    place-items: center;
    color: white;
    background: rgb(23 23 22 / 70%);
    border-radius: 20px;
    backdrop-filter: blur(6px);
  }
  .number {
    left: 5px;
    bottom: 5px;
    font: 500 11px/18px var(--sans);
    font-variant-numeric: tabular-nums;
    min-width: 18px;
    padding: 0 4px;
  }
  .remove {
    top: 4px;
    right: 4px;
    width: 21px;
    height: 21px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms;
  }
  .file:hover .remove,
  .file:has(:focus-visible) .remove {
    opacity: 1;
    pointer-events: auto;
  }
  .remove:hover {
    background: rgb(23 23 22 / 90%);
  }
</style>
