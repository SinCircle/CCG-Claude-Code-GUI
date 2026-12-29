<script lang="ts">
  import { ListTree } from 'lucide-svelte'
  import { t } from './session.svelte'

  let { enabled, toggle }: { enabled: boolean; toggle: () => void } = $props()
  const label = $derived(t('包含执行过程', 'Include intermediate steps'))
</script>

<button class="search-process" title={label} aria-label={label} aria-pressed={enabled} onclick={toggle}>
  <ListTree size={15} />
</button>

<style>
  .search-process {
    flex: none;
    width: 24px;
    height: 24px;
    color: var(--muted);
    border-radius: 6px;
  }
  .search-process:hover,
  .search-process[aria-pressed='true'] {
    color: var(--ink);
    background: var(--hover);
  }
  .search-process[aria-pressed='true'] {
    color: var(--accent);
  }
</style>
