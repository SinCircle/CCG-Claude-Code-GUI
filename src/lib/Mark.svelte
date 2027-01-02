<script lang="ts">
  import { prefersReducedMotion } from 'svelte/motion'
  import { appearance } from './settings/personalization.svelte'
  import { pick, preparePicture, type Artwork } from './settings/persona'
  import { showMark } from './motion'
  import deepseek from './deepseek/logo.svg'
  // https://platform.claude.com/docs/en/manage-claude/oauth-apps/buttons#logo-file
  import logo from './claude-logo.svg'
  // Original Claude Code Action frames, with one 140 ms step per visible pose.
  // https://github.com/anthropics/claude-code-action/blob/main/src/github/operations/comments/common.ts#L3-L4
  import working from './claude-working.gif'

  let {
    size = 28,
    active = false,
    preview,
    home = false,
    element = $bindable(),
  }: {
    size?: number
    active?: boolean
    preview?: Artwork
    home?: boolean
    element?: HTMLImageElement
  } = $props()

  // Pick once per appearance. Clock updates and text deltas must never
  // restart an animation or change the image mid-thought.
  const seed = Math.random()
  const moving = $derived(active && !prefersReducedMotion.current)
  const art = $derived(
    preview ?? pick(moving ? appearance.persona.motion : appearance.persona.still, seed),
  )
  let url = $state<string>()
  $effect(() => {
    if (!(art instanceof Blob)) return
    // The editor still previews the chosen motion image with reduced
    // motion on, but only its first frame. In chat we use the still set.
    let disposed = false
    let src: string | undefined
    function display(blob: Blob) {
      if (!disposed) url = src = URL.createObjectURL(blob)
    }
    if (preview && active && !moving) {
      url = undefined
      void preparePicture(art, 'still').then(display, () => {})
    } else display(art)
    return () => {
      disposed = true
      if (src) URL.revokeObjectURL(src)
    }
  })
  function intro(node: HTMLElement) {
    if (home) return showMark(node)
  }
</script>

{#if art === 'deepseek' && moving}
  <span class="whale" aria-hidden="true" style:width={size + 'px'} style:height={size + 'px'}></span>
{:else}
  <img
    bind:this={element}
    use:intro
    class:home
    class:fish={art === 'deepseek'}
    class:pending={!preview && !active && !appearance.ready}
    src={art === 'claude' ? (moving ? working : logo) : art === 'deepseek' ? deepseek : url}
    width={size}
    height={size}
    alt={home ? 'CCG' : ''}
    draggable="false"
  />
{/if}

<style>
  img,
  .whale {
    display: block;
    object-fit: contain;
    flex-shrink: 0;
    user-select: none;
    pointer-events: none;
  }
  .pending {
    visibility: hidden;
  }
  .whale {
    background: #4d6bfe;
    mask: url('./deepseek/running-whale@2x.png') center / contain no-repeat;
    mask-mode: alpha;
  }
  :global(.dark) .whale {
    background: #839bff;
  }
  :global(.dark) .fish {
    filter: brightness(1.32) saturate(0.82);
  }
  @media (max-height: 620px) {
    .home {
      width: 40px;
      height: 40px;
    }
  }
</style>
