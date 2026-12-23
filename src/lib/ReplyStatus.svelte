<script lang="ts">
  import type { Snippet } from 'svelte'
  import { t } from './session.svelte'
  import { showTool } from './motion'
  import Mark from './Mark.svelte'
  import ToolIcon from './fold/ToolIcon.svelte'

  let {
    stage,
    priority,
    retrying = false,
    children,
  }: {
    stage: string
    priority: string
    retrying?: boolean
    children?: Snippet<[standalone: boolean]>
  } = $props()
  function activity(status: string) {
    // Progress owns both the waiting label and the time since the last signal.
    if (status === 'waiting') return ''
    if (status === 'requesting') return t('正在思考…', 'Thinking…')
    if (status === 'reporting') return t('正在汇报…', 'Reporting…')
    if (status === 'streaming' || status === 'responding') return t('正在回复…', 'Responding…')
    if (status === 'tool_use' || status === 'tool_running') return ''
    return t('正在等待回复…', 'Waiting for a reply…')
  }
  const label = $derived(priority || activity(stage))
</script>

<span class="status-icon">
  {#if retrying}
    <span class="retry-icon" use:showTool><ToolIcon name="Retry" active /></span>
  {:else}
    <Mark size={18} active />
  {/if}
</span>
{#if label}<span class="ellipsis" title={priority || undefined}>{label}</span>{/if}
{@render children?.(!label)}

<style>
  .status-icon,
  .retry-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 18px;
  }
</style>
