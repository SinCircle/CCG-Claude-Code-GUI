<script lang="ts">
  import { ChevronRight } from 'lucide-svelte'
  import { version } from '../../../package.json'
  import RunIcon from '../RunIcon.svelte'
  import { t } from '../session.svelte'
  let notices = $state<Promise<string>>()
  async function loadNotices() {
    const response = await fetch(
      import.meta.env.DEV ? '/dist/THIRD-PARTY-NOTICES.txt' : '/THIRD-PARTY-NOTICES.txt',
    )
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw Error()
    return response.text()
  }
</script>

<div class="settings-list">
  <div class="settings-row">
    <span class="settings-label">CCG</span>
    <span class="app-version">v{version}</span>
  </div>
  <details
    class="notices"
    ontoggle={(e) => {
      if (e.currentTarget.open) notices ??= loadNotices()
    }}
  >
    <summary><ChevronRight size={14} />{t('第三方许可', 'Third-party licenses')}</summary>
    {#if notices}
      {#await notices}
        <RunIcon state="running" label={t('正在读取', 'Loading')} />
      {:then text}
        <pre>{text}</pre>
      {:catch}
        <p>{t('无法读取第三方许可。', 'Unable to load third-party licenses.')}</p>
      {/await}
    {/if}
  </details>
</div>

<style>
  .app-version {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    user-select: text;
  }
  .notices {
    margin-inline: var(--inset);
    padding: 9px 0;
    border-top: 1px solid var(--line);
  }
  .notices summary {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    cursor: pointer;
    font-size: 13px;
    color: var(--muted);
  }
  .notices summary:hover {
    color: var(--ink);
  }
  .notices summary :global(svg) {
    transition: rotate 180ms var(--ease-out);
  }
  .notices[open] summary :global(svg) {
    rotate: 90deg;
  }
  .notices pre {
    font: 12px/1.65 var(--mono);
    max-height: min(420px, 55vh);
    overflow: auto;
    background: var(--bg);
    padding: 12px 14px;
    border-radius: 9px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    margin: 8px 0 0;
  }
</style>
