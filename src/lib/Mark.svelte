<script lang="ts">
  import { prefersReducedMotion } from 'svelte/motion'
  import { showMark } from './motion'
  // https://platform.claude.com/docs/en/manage-claude/oauth-apps/buttons#logo-file
  import logo from './claude-logo.svg'
  // Anthropic's Claude Code Action spinner, bundled locally to keep sessions offline.
  // https://github.com/anthropics/claude-code-action/blob/main/src/github/operations/comments/common.ts#L3-L4
  import working from './claude-working.gif'

  let { size = 28, active = false }: { size?: number; active?: boolean } = $props()
</script>

<img
  use:showMark
  src={active && !prefersReducedMotion.current ? working : logo}
  width={size}
  height={size}
  alt=""
  draggable="false"
/>

<style>
  img {
    display: block;
    flex-shrink: 0;
    user-select: none;
    pointer-events: none;
  }
</style>
