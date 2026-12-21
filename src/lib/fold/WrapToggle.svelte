<script lang="ts">
  import { WrapText } from 'lucide-svelte'
  import type { Lang } from './feed'

  let { lang, wrap = $bindable(false) }: { lang: Lang; wrap: boolean } = $props()
  const zh = $derived(lang === 'zh')
</script>

<button
  type="button"
  class="wrap-toggle"
  aria-pressed={wrap}
  aria-label={zh ? '自动换行' : 'Word wrap'}
  title={wrap ? (zh ? '关闭自动换行' : 'Disable word wrap') : zh ? '开启自动换行' : 'Enable word wrap'}
  onclick={() => (wrap = !wrap)}
>
  <WrapText size={14} />
</button>

<style>
  button {
    width: 26px;
    height: 26px;
    flex: none;
    color: var(--muted);
    border-radius: 6px;
  }
  button[aria-pressed='true'],
  button:hover {
    color: var(--ink);
    background: var(--hover);
  }
</style>
