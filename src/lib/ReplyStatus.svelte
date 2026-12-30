<script lang="ts">
  import ActivityIcon from './fold/ActivityIcon.svelte'
  import Progress from './Progress.svelte'
  import type { ReplyState } from './replyState.svelte'

  let { state, progress = false }: { state: ReplyState; progress?: boolean } = $props()
</script>

<span class="glyph">
  <ActivityIcon name={state.kind === 'retry' ? 'Retry' : undefined} active />
</span>
{#if state.label}<span class="ellipsis" title={state.label}>{state.label}</span>{/if}
{#if progress}
  <Progress
    standalone={!state.label}
    waiting={state.kind === 'waiting'}
    compacting={state.kind === 'compacting'}
  />
{/if}
