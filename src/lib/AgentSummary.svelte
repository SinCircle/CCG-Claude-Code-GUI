<script lang="ts">
  import type { RunState } from './taskState'
  import RunIcon from './RunIcon.svelte'
  import TaskMetrics, { type Sample } from './TaskMetrics.svelte'
  import RowIndicator from './RowIndicator.svelte'
  import ToolIcon from './fold/ToolIcon.svelte'
  import RollingText from './fold/RollingText.svelte'
  import { ui } from './session.svelte'

  let {
    label,
    task,
    detail,
    glyph,
    toolActive = false,
    statusLabel,
  }: {
    label: string
    task: Sample & { status: RunState }
    detail?: string
    glyph?: string
    toolActive?: boolean
    statusLabel?: string
  } = $props()
</script>

<span class="agent-summary">
  <span class="identity">
    <span class="title ellipsis">{label}</span>
    <TaskMetrics {task} />
    <RowIndicator>
      <RunIcon state={task.status} label={statusLabel} />
    </RowIndicator>
  </span>
  {#if detail}
    <span class="sub">
      {#if glyph}<ToolIcon name={glyph} active={toolActive} />{/if}
      <RollingText lang={ui.app.lang} id={detail} label={detail} />
    </span>
  {/if}
</span>

<style>
  .agent-summary {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 1px;
    container-type: inline-size;
  }
  .identity,
  .sub {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .title {
    flex: 1;
    font: var(--ui-font);
    color: var(--agent-title, var(--ink));
  }
  .sub {
    gap: 6px;
    --roll-height: 20px;
    font-size: 12px;
    line-height: var(--roll-height);
    color: var(--muted);
  }
  @container (width < 280px) {
    .identity {
      gap: 5px;
    }
    .identity :global(.token-unit) {
      display: none;
    }
  }
</style>
