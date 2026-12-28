<script lang="ts">
  import { prefersReducedMotion } from 'svelte/motion'
  import Mark from '../Mark.svelte'
  import { paceTool, showMark, showTool, swapIcon } from '../motion'
  import ToolIcon from './ToolIcon.svelte'

  let {
    name,
    active,
    coasting = false,
  }: {
    name?: string
    active: boolean
    coasting?: boolean
  } = $props()

  function enter(node: HTMLElement) {
    if (!name) return showMark(node)
    if (active) showTool(node)
  }
</script>

<!-- The slot stays put. Only a change of glyph replaces the drawing. -->
<span class="slot" use:enter>
  {#each [name] as icon (icon)}
    <span class="face" transition:swapIcon use:paceTool={coasting && !prefersReducedMotion.current}>
      {#if icon}
        <ToolIcon name={icon} {active} {coasting} />
      {:else}
        <Mark size={18} active />
      {/if}
    </span>
  {/each}
</span>

<style>
  .slot,
  .face {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
  }
  .face {
    grid-area: 1 / 1;
  }
</style>
