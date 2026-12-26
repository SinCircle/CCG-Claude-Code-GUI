<script lang="ts">
  import type { Snippet } from 'svelte'
  import { RotateCw } from 'lucide-svelte'
  let {
    refresh,
    label,
    loading = false,
    disabled = false,
    children,
  }: {
    refresh: () => void
    label: string
    loading?: boolean
    disabled?: boolean
    children?: Snippet
  } = $props()
</script>

<div class="page-actions">
  {@render children?.()}
  <button
    class="icon reload"
    type="button"
    aria-label={label}
    title={label}
    aria-busy={loading}
    disabled={disabled || loading}
    onclick={refresh}
  >
    <RotateCw size={15} class={loading ? 'spin' : ''} />
  </button>
</div>

<style>
  .page-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 7px;
    margin-left: auto;
    min-width: 0;
    flex-wrap: wrap;
  }
  .reload {
    flex: none;
  }
  @container settings (max-width:440px) {
    .page-actions {
      gap: 4px;
    }
  }
</style>
