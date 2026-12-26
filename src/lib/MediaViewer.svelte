<script lang="ts">
  import { onMount } from 'svelte'
  import { X } from 'lucide-svelte'
  import { basename } from './claude'
  import { t } from './session.svelte'
  import { player } from './media.svelte'
  import MediaFrame from './MediaFrame.svelte'
  import MediaControls from './MediaControls.svelte'

  let dialog: HTMLDialogElement
  let parking: HTMLDivElement

  $effect(() => {
    if (player.view) {
      if (!dialog.open) {
        dialog.showModal()
        dialog.focus({ preventScroll: true })
      }
    } else if (dialog.open) dialog.close()
  })
  onMount(() => {
    player.parking = parking
    function key(e: KeyboardEvent) {
      const track = player.view
      if (!track || !dialog.open || !dialog.contains(e.target as Node)) return
      e.stopImmediatePropagation()
      if (e.key === 'Escape') player.collapse()
      else if (e.ctrlKey || e.metaKey || e.altKey || e.target instanceof HTMLInputElement) return
      else if (e.key === ' ' && !(e.target as Element).closest('.controls, .close')) track.toggle()
      else if (e.key === 'ArrowRight') track.seek(track.time + 5)
      else if (e.key === 'ArrowLeft') track.seek(track.time - 5)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      player.collapse()
      player.stop()
      player.parking = undefined
    }
  })
</script>

<div hidden bind:this={parking}></div>
<dialog
  class="media-viewer"
  bind:this={dialog}
  aria-label={t('视频预览', 'Video preview')}
  oncancel={(e) => {
    e.preventDefault()
    player.collapse()
  }}
  onpointerdown={(e) => {
    if (e.target === dialog) player.collapse()
  }}
>
  {#if player.view}
    {@const track = player.view}
    <button
      class="close"
      title={t('关闭', 'Close') + ' · Esc'}
      aria-label={t('关闭', 'Close')}
      onclick={() => player.collapse()}
    >
      <X size={18} />
    </button>
    <span class="name ellipsis">{basename(track.path)}</span>
    {#if track.failed}
      <span>{t('无法播放此视频格式。', 'This video format cannot be played.')}</span>
    {:else}
      {#key track}<MediaFrame {track} full />{/key}
    {/if}
    <MediaControls {track} mode="full" />
  {/if}
</dialog>

<style>
  dialog {
    --veil: rgb(12 12 13 / 88%);
    color: #fff;
    font: var(--ui-font);
  }
  dialog[open] {
    opacity: 1;
    transition: opacity var(--modal-time) var(--ease-out);
    @starting-style {
      opacity: 0;
    }
  }
  .name {
    position: absolute;
    top: 21px;
    max-width: calc(100% - 130px);
  }
  .close {
    position: absolute;
    right: 16px;
    top: 16px;
    background: rgb(32 32 32 / 86%);
    border: 1px solid #ffffff29;
    border-radius: 50%;
    width: 34px;
    height: 34px;
  }
  .close:hover {
    color: white;
    background: #ffffff24;
  }
  dialog :global(.controls.full) {
    position: absolute;
    bottom: 14px;
  }
</style>
