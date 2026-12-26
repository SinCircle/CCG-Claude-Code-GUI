<script lang="ts">
  import { onMount } from 'svelte'
  import { basename } from './claude'
  import { prepare, type Track } from './media.svelte'
  import MediaFrame from './MediaFrame.svelte'
  import MediaControls from './MediaControls.svelte'

  let { cwd, path, description }: { cwd: string; path: string; description: string } = $props()
  let track = $state.raw<Track>()
  onMount(() => {
    let live = true
    void prepare(cwd, path, true, () => live)
      .then((ready) => {
        if (live) track = ready
        else if (ready) {
          ready.embedded = false
          ready.releaseIfUnused()
        }
      })
      .catch(() => {
        // The ordinary file link remains usable for a missing or out-of-project file.
      })
    return () => {
      live = false
      if (!track) return
      track.embedded = false
      track.releaseIfUnused()
    }
  })
</script>

{#if track}
  <span
    class="media-card"
    class:video={track.video && !track.failed}
    style:--ratio={track.ratio}
    role="group"
    aria-label={description || basename(path)}
    data-file-path={path}
  >
    {#if track.video && !track.failed}<MediaFrame {track} />{/if}
    <MediaControls {track} mode="inline" />
  </span>
{/if}

<style>
  .media-card {
    display: block;
    container-type: inline-size;
    max-width: min(100%, 440px);
    margin-top: 0.5em;
    border-radius: 13px;
    font: var(--ui-font);
  }
  .video {
    max-width: min(100%, clamp(248px, calc(min(52vh, 420px) * var(--ratio) + 2px), 600px));
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .video :global(.frame) {
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
  }
  .video :global(.controls) {
    border: none;
  }
  @media (prefers-reduced-motion: no-preference) {
    .media-card {
      transition: opacity 180ms var(--ease-out);
      @starting-style {
        opacity: 0;
      }
    }
  }
</style>
