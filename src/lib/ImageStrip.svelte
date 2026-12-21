<script lang="ts">
  import { X } from 'lucide-svelte'
  import type { Attachment, Lang } from './claude'

  let {
    files,
    lang,
    onremove,
  }: { files: (Attachment | string)[]; lang: Lang; onremove?: (n: number) => void } = $props()
  const zh = $derived(lang === 'zh')
  let touchIndex = $state<number>()
</script>

<div class:previews={!!onremove} class:images={!onremove}>
  {#each files as file, i}
    {@const label = (zh ? '图片 ' : 'Image ') + (i + 1)}
    <div class="file" class:armed={touchIndex === i} data-image={i + 1}>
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
      </button>
      <span class="corner">
        <span class="number" aria-hidden="true">{i + 1}</span>
        {#if onremove}
          <button
            class="remove"
            type="button"
            aria-label={(zh ? '移除图片 ' : 'Remove image ') + (i + 1)}
            onblur={() => (touchIndex = undefined)}
            onclick={(e) => {
              // A touch on the number reveals the action before committing it.
              if ('pointerType' in e && e.pointerType === 'touch' && touchIndex !== i) {
                touchIndex = i
                e.currentTarget.focus({ preventScroll: true })
                return
              }
              touchIndex = undefined
              onremove?.(i + 1)
            }}
          >
            <X size={13} />
          </button>
        {/if}
      </span>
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
  .corner {
    position: absolute;
    top: 4px;
    right: 4px;
    display: grid;
    place-items: center;
    min-width: 21px;
    height: 21px;
    color: white;
    background: rgb(23 23 22 / 70%);
    border-radius: 20px;
    backdrop-filter: blur(6px);
    pointer-events: none;
    user-select: none;
  }
  .number,
  .remove {
    grid-area: 1 / 1;
    transition:
      opacity 140ms var(--ease-out),
      background-color 140ms var(--ease-out);
  }
  .number {
    width: 100%;
    text-align: center;
    font: 500 11px/21px var(--sans);
    font-variant-numeric: tabular-nums;
    padding: 0 4px;
    opacity: calc(1 - var(--show-remove, 0));
  }
  .remove {
    width: 100%;
    height: 100%;
    color: inherit;
    border-radius: inherit;
    opacity: var(--show-remove, 0);
    pointer-events: auto;
  }
  .previews .file:is(.armed, :has(.remove:focus-visible)) {
    --show-remove: 1;
  }
  @media (hover: hover) {
    .previews .file:hover {
      --show-remove: 1;
    }
  }
  .remove:hover {
    color: inherit;
    background: rgb(23 23 22 / 55%);
  }
</style>
