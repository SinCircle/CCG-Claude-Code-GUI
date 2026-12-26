<script lang="ts">
  import {
    Maximize,
    Pause,
    Play,
    Volume1,
    Volume2,
    VolumeX,
    X,
    LoaderCircle,
    ExternalLink,
  } from 'lucide-svelte'
  import { basename } from './claude'
  import { t, ui } from './session.svelte'
  import { player, mediaTime, type Track } from './media.svelte'

  let { track, mode }: { track: Track; mode: 'header' | 'inline' | 'full' } = $props()
  const header = $derived(mode === 'header')
  const play = $derived(track.playing ? t('暂停', 'Pause') : t('播放', 'Play'))
  const muted = $derived(player.muted || !player.volume)
  const sound = $derived(muted ? t('取消静音', 'Unmute') : t('静音', 'Mute'))
  const elapsed = $derived(mediaTime(track.time))
  const duration = $derived(mediaTime(track.duration))
  const title = $derived(basename(track.path))
</script>

<div class="controls" class:header class:full={mode === 'full'} role="group" aria-label={title} {title}>
  {#if track.failed}
    <button
      class="fallback"
      onclick={() => ui.app.openExternal(track.path)}
      title={t('无法预览，用默认应用打开', 'Preview unavailable. Open with default app')}
    >
      <ExternalLink size={14} /><span class="ellipsis">
        {t('用默认应用打开', 'Open with default app')}
      </span>
    </button>
  {:else}
    <button class="play" aria-label={play} title={play} onclick={() => track.toggle()}>
      {#if track.waiting}<LoaderCircle size={15} class="spin" />
      {:else if track.playing}<Pause size={14} fill="currentColor" />
      {:else}<Play size={14} fill="currentColor" />{/if}
    </button>
    <span class="elapsed">{elapsed}</span>
    <input
      class="seek"
      type="range"
      min="0"
      max={track.duration || 1}
      step="any"
      disabled={!track.duration}
      value={track.time}
      style:--filled={(track.duration ? (100 * track.time) / track.duration : 0) + '%'}
      oninput={(e) => track.seek(e.currentTarget.valueAsNumber)}
      aria-label={t('播放进度', 'Seek')}
      aria-valuetext={elapsed + ' / ' + duration}
      title={elapsed + ' / ' + duration}
    />
    <span class="duration">{duration}</span>
    <div class="sound">
      <button aria-label={sound} title={sound} onclick={() => player.sound(player.volume || 1, !muted)}>
        {#if muted}<VolumeX size={16} />{:else if player.volume < 0.5}<Volume1
            size={16}
          />{:else}<Volume2 size={16} />{/if}
      </button>
      <div class="level">
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={muted ? 0 : player.volume}
          aria-label={t('音量', 'Volume')}
          title={t('音量', 'Volume')}
          style:--filled={(muted ? 0 : 100 * player.volume) + '%'}
          oninput={(e) => player.sound(e.currentTarget.valueAsNumber)}
        />
      </div>
    </div>
    {#if track.video && mode !== 'full'}
      <button
        aria-label={t('全屏预览', 'Full screen preview')}
        title={t('全屏预览', 'Full screen preview')}
        onclick={() => player.expand(track)}
      >
        <Maximize size={15} />
      </button>
    {/if}
  {/if}
  {#if header}
    <button
      class="stop"
      aria-label={t('停止播放', 'Stop playback')}
      title={t('停止播放', 'Stop playback')}
      onclick={() => player.stop()}
    >
      <X size={15} />
    </button>
  {/if}
</div>

<style>
  .controls {
    --surface: var(--panel);
    --rail: color-mix(in srgb, currentColor 19%, transparent);
    --played: var(--accent);
    --over: var(--hover);
    color: var(--muted);
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    min-width: 0;
    padding: 7px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 13px;
    font: var(--meta-font);
    font-variant-numeric: tabular-nums;
    user-select: none;
  }
  .header {
    --surface: var(--bg);
    --played: currentColor;
    flex: 0 1 264px;
    min-width: min(218px, 30vw);
    padding: 0;
    border: 0;
    gap: 1px;
    margin-right: 7px;
    font-size: 11.5px;
  }
  .full {
    --surface: #242424;
    --over: #ffffff24;
    --played: #fff;
    color: #f6f6f6;
    width: min(480px, calc(100% - 36px));
    border-color: #ffffff26;
    border-radius: 28px;
    padding: 5px 10px;
  }
  button {
    flex: none;
    border-radius: 50%;
    width: 28px;
    height: 28px;
    color: inherit;
  }
  button:hover:not(:disabled) {
    background: var(--over);
    color: inherit;
  }
  input:focus-visible,
  button:focus-visible {
    outline: 1px solid currentColor;
    outline-offset: 0;
  }
  .controls:not(.header, .full) .play {
    background: var(--ink);
    color: var(--bg);
  }
  .play :global(.lucide-play) {
    margin-left: 2px;
  }
  .fallback {
    flex: 1;
    min-width: 0;
    border-radius: 7px;
  }
  .elapsed,
  .duration {
    margin: 0 3px;
    white-space: nowrap;
  }
  input {
    appearance: none;
    height: 24px;
    min-width: 0;
    margin: 0;
    cursor: pointer;
    border-radius: 4px;
    background: linear-gradient(to right, var(--played) var(--filled), var(--rail) var(--filled))
      center / 100% 3px no-repeat;
  }
  input:disabled {
    cursor: default;
  }
  input::-webkit-slider-thumb {
    appearance: none;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--played);
    scale: 0;
    transition: scale 120ms var(--ease-out);
  }
  input:enabled:is(:hover, :active, :focus-visible)::-webkit-slider-thumb {
    scale: 1;
  }
  .seek {
    flex: 1;
    width: 0;
  }
  .sound {
    display: flex;
    align-items: center;
    position: relative;
  }
  .level {
    position: absolute;
    right: 100%;
    background: var(--surface);
    padding: 0 7px;
    border-radius: 7px;
    display: flex;
    align-items: center;
    z-index: 1;
    opacity: 0;
    pointer-events: none;
    transition: opacity 130ms var(--ease-out);
  }
  .level input {
    width: 68px;
  }
  .sound:is(:hover, :focus-within) .level {
    pointer-events: auto;
    opacity: 1;
  }
  @media (max-width: 760px) {
    .header {
      flex-basis: 196px;
      min-width: 160px;
      margin-right: 0;
    }
    .header .duration {
      display: none;
    }
  }
  @media (max-width: 620px) {
    .header {
      flex-basis: 145px;
      min-width: 132px;
    }
    .header .elapsed {
      display: none;
    }
    .header button {
      width: 24px;
    }
  }
  @container (width < 300px) {
    .controls:not(.header) .duration {
      display: none;
    }
  }
  @container (width < 220px) {
    .controls:not(.header) .elapsed,
    .controls:not(.header) .sound {
      display: none;
    }
  }
</style>
