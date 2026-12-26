<script lang="ts">
  import { ArrowUpRight, ChevronRight, CircleDot, Star } from 'lucide-svelte'
  import { version } from '../../../package.json'
  import RunIcon from '../RunIcon.svelte'
  import SetupRow from './SetupRow.svelte'
  import { t } from '../session.svelte'
  import { openWebLink } from '../webLink'

  const repo = 'SinCircle/CCG-Claude-Code-GUI'
  const github = `https://github.com/${repo}`
  const issue = `${github}/issues/new?body=${encodeURIComponent(`CCG v${version}\n\n`)}`
  let linkFailed = $state(false)
  let showChanges = $state(false)

  async function open(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
    linkFailed = false
    try {
      await openWebLink(event, event.currentTarget)
    } catch {
      linkFailed = true
    }
  }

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
  <SetupRow />
  <details class="changelog" bind:open={showChanges}>
    <summary><ChevronRight size={14} />{t('更新日志', 'Changelog')}</summary>
    {#if showChanges}
      {#await import('./Changelog.svelte')}
        <RunIcon state="running" label={t('正在读取', 'Loading')} />
      {:then entry}
        <entry.default />
      {:catch}
        <p>{t('无法读取更新日志。', 'Unable to load the changelog.')}</p>
      {/await}
    {/if}
  </details>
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

<h2>GitHub</h2>
<div class="settings-list">
  <div class="settings-row">
    <a
      class="settings-label repo"
      href={github}
      title={t('项目主页', 'Repository')}
      onclick={open}
      onauxclick={open}
    >
      <span>{repo}</span><ArrowUpRight size={15} />
    </a>
    <a class="settings-action" href={github} onclick={open} onauxclick={open}>
      <Star size={15} />{t('点个 Star', 'Star on GitHub')}
    </a>
  </div>
  <div class="settings-row">
    <span class="settings-label">{t('问题与建议', 'Bugs and suggestions')}</span>
    <a class="settings-action" href={issue} onclick={open} onauxclick={open}>
      <CircleDot size={15} />{t('新建 Issue', 'New issue')}
    </a>
  </div>
</div>
{#if linkFailed}
  <p class="settings-note" role="alert">{t('无法打开 GitHub 链接。', 'Could not open GitHub.')}</p>
{/if}

<style>
  a {
    display: inline-flex;
    align-items: center;
    color: inherit;
    text-decoration: none;
    transition:
      background-color 130ms var(--ease-out),
      color 130ms var(--ease-out);
  }
  .repo {
    gap: 4px;
  }
  .repo :global(svg) {
    flex: none;
    color: var(--muted);
  }
  .repo:hover span {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .app-version {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    user-select: text;
  }
  details {
    margin-inline: var(--inset);
    padding: 9px 0;
    border-top: 1px solid var(--line);
  }
  summary {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    cursor: pointer;
    font-size: 13px;
    color: var(--muted);
  }
  summary:is(:hover, :focus-visible) {
    color: var(--ink);
  }
  summary:focus-visible {
    outline: 1px solid var(--muted);
    outline-offset: 2px;
    border-radius: 5px;
  }
  summary :global(svg) {
    transition: rotate 180ms var(--ease-out);
  }
  details[open] summary :global(svg) {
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
