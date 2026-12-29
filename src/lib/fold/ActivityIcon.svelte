<script module lang="ts">
  // Horizontal ink centres in CSS pixels, relative to the centre of each
  // 16px SVG. Use the loop average, never chase individual moving strokes.
  const inkX: Record<string, number> = {
    Read: -0.1,
    Image: -0.1,
    Bash: -0.15,
    Shell: -0.15,
    PowerShell: -0.2,
    Write: -0.6,
    Edit: -0.95,
    MultiEdit: -1.1,
    NotebookEdit: -1.75,
    Grep: -0.4,
    Glob: -0.25,
    ToolSearch: -0.65,
    WebFetch: -0.1,
    Workflow: 1.15,
    ListAgents: -0.85,
    ListPeers: -0.85,
    AskUserQuestion: -0.8,
    Skill: -0.15,
    MCP: 0.3,
  }

  function toolCenter(name: string) {
    const key = name.startsWith('mcp__') ? 'MCP' : name
    return (Object.hasOwn(inkX, key) ? inkX[key] : 0) + 'px'
  }
</script>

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
    <span
      class="face"
      style:--ink-x={icon && toolCenter(icon)}
      transition:swapIcon
      use:paceTool={coasting && !prefersReducedMotion.current}
    >
      {#if icon}
        <ToolIcon name={icon} {active} {coasting} />
      {:else}
        <Mark size={18} active />
      {/if}
    </span>
  {/each}
</span>

<style>
  .slot {
    /* The 18px Claude mark stays fixed. Both faces scale about its optical centre. */
    --mark-x: 0.35px;
  }
  .slot,
  .face {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    transform-origin: calc(50% + var(--mark-x)) center;
  }
  .face {
    grid-area: 1 / 1;
  }
  .face :global(.tool-icon) {
    translate: calc(var(--mark-x) - var(--ink-x)) 0;
  }
</style>
