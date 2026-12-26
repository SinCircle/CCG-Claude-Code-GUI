<script lang="ts">
  import { Play } from 'lucide-svelte'
  import { player, type Track } from './media.svelte'
  import { t } from './session.svelte'
  let { track, full = false }: { track: Track; full?: boolean } = $props()
  const surface = (node: HTMLElement) => track.attach(node, full)
  const label = $derived(track.playing ? t('暂停', 'Pause') : t('播放', 'Play'))
</script>

<button
  class="frame"
  class:full
  use:surface
  style:--ratio={track.ratio}
  aria-label={label}
  onclick={() => track.toggle()}
  ondblclick={() => (full ? player.collapse() : player.expand(track))}
>
  {#if !track.playing && !track.waiting}
    <span><Play size={21} fill="currentColor" /></span>
  {/if}
</button>

<style>
  .frame {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    place-items: center;
    width: 100%;
    aspect-ratio: var(--ratio);
    max-height: min(52vh, 420px);
    overflow: hidden;
    border-radius: 11px;
    background: #181818;
    color: white;
  }
  .frame:hover:not(:disabled) {
    background: #181818;
    color: white;
  }
  .frame :global(video) {
    display: block;
    width: 100%;
    height: 100%;
    min-height: 0;
    object-fit: contain;
    pointer-events: none;
  }
  .frame.full {
    width: min(calc(100vw - 48px), calc((100dvh - 128px) * var(--ratio)));
    max-height: calc(100dvh - 128px);
    border-radius: 0;
  }
  span {
    position: absolute;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding-left: 2px;
    border-radius: 50%;
    background: rgb(20 20 21 / 70%);
    border: 1px solid #ffffff30;
    transition: background 150ms var(--ease-out);
  }
  .frame:hover span {
    background: rgb(20 20 21 / 85%);
  }
</style>
