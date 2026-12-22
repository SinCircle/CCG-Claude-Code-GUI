<script lang="ts">
  import { untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { ChevronRight, RefreshCw, RotateCcw } from 'lucide-svelte'
  import { desktop, t, ui } from '../session.svelte'
  import { disclose } from '../motion'
  import RunIcon from '../RunIcon.svelte'
  import SearchBox from './SearchBox.svelte'
  import Switch from './Switch.svelte'
  import { McpList } from './mcpServers.svelte'

  const app = $derived(ui.app)
  const project = $derived(app.view === 'chat' && !!app.cwd)
  const list = $derived.by(() => {
    const session = app
    if (!project || session.status !== 'ready') return
    // The shared session snapshot is a starting point, not a refresh trigger.
    return untrack(() => McpList.open(session))
  })
  const expanded = new SvelteSet<string>()
  let query = $state('')
  const servers = $derived(list?.servers ?? [])
  const filter = $derived(query.trim().toLowerCase())
  const visible = $derived(servers.filter((row) => row.name.toLowerCase().includes(filter)))
  const status = $derived({
    connected: t('已连接', 'Connected'),
    disabled: t('已停用', 'Disabled'),
    failed: t('连接失败', 'Connection failed'),
    pending: t('连接中', 'Connecting'),
    'needs-auth': t('需要登录', 'Sign-in required'),
    unknown: t('状态未知', 'Unknown status'),
  })
  const issue = $derived(
    {
      '': '',
      unsupported: t(
        '当前版本的 Claude Code 不支持此操作。',
        'This version of Claude Code does not support this action.',
      ),
      status: t('无法获取最新状态，请重试。', 'Could not get the latest status. Try refreshing.'),
      toggle: t(
        '未能确认启用状态，请刷新后重试。',
        'Could not confirm the change. Refresh and try again.',
      ),
      reconnect: t(
        '重连失败，请检查连接或登录状态。',
        'Could not reconnect. Check your connection or sign in.',
      ),
    }[list?.issue ?? ''],
  )

  $effect(() => {
    const current = list
    query = ''
    expanded.clear()
    if (!current) return
    untrack(() => void current.refresh())
    return () => current.dispose()
  })

  // Follow the CLI only while a connection is settling and this page is open.
  $effect(() => {
    const current = list
    if (!current || current.refreshing || current.issue || !servers.some((s) => s.status === 'pending'))
      return
    const timer = window.setTimeout(() => void current.refresh(undefined, true), 3000)
    return () => clearTimeout(timer)
  })
</script>

{#if !project}
  <p class="settings-empty" role="status">
    {app.view === 'native'
      ? t('返回会话后即可管理 MCP 服务器。', 'Return to the chat to manage MCP servers.')
      : t('打开项目后即可管理 MCP 服务器。', 'Open a project to manage MCP servers.')}
  </p>
{:else if app.status === 'starting' || app.checkingTrust}
  <p class="settings-empty" role="status">
    <RunIcon state="running" label={t('正在连接 Claude Code', 'Connecting to Claude Code')} />
  </p>
{:else if !list}
  <div class="settings-list">
    <div class="settings-row">
      <span class="settings-note">{t('Claude Code 未连接。', 'Claude Code is disconnected.')}</span>
      {#if desktop}
        <button class="settings-action" onclick={() => void app.connect()}>
          {t('连接', 'Connect')}
        </button>
      {/if}
    </div>
  </div>
{:else}
  <div class="settings-toolbar">
    {#if servers.length >= 5 || query}
      <SearchBox label={t('搜索服务器', 'Search servers')} bind:value={query} />
    {:else}
      <h2 title={app.cwd}>
        {t('当前项目', 'Current project')}<span class="settings-context">
          · {app.cwd.split(/[\\/]/).filter(Boolean).pop() || app.cwd}
        </span>
      </h2>
    {/if}
    <button
      class="icon"
      title={t('刷新', 'Refresh')}
      aria-label={t('刷新', 'Refresh')}
      aria-busy={list.refreshing}
      disabled={list.refreshing}
      onclick={() => void list.refresh()}
    >
      {#if list.refreshing && !list.changing}<RunIcon
          state="running"
          label={t('刷新', 'Refresh')}
        />{:else}<RefreshCw size={15} />{/if}
    </button>
  </div>
  {#if issue && (!list.issueFor || !visible.some((row) => row.name === list.issueFor))}
    <p class="issue empty" role="alert">{issue}</p>
  {/if}
  <div class:settings-list={visible.length > 0}>
    {#each visible as server (server.name)}
      {@const pending = list.changing?.serverName === server.name ? list.changing : undefined}
      {@const count = server.tools?.length ?? 0}
      {@const open = expanded.has(server.name)}
      <div class="settings-row server">
        <div class="details">
          <div class="settings-label name">{server.name}</div>
          <div class="meta settings-note">
            <span class="state" data-state={server.status}>{status[server.status]}</span>
            {#if count}
              <button
                class="tools"
                aria-expanded={open}
                aria-label={t(server.name + ' 的工具', 'Tools for ' + server.name)}
                onclick={() => (open ? expanded.delete(server.name) : expanded.add(server.name))}
              >
                {count}{t(' 个工具', count === 1 ? ' tool' : ' tools')}<ChevronRight size={13} />
              </button>
            {/if}
          </div>
          {#if issue && list.issueFor === server.name}
            <p class="issue" role="alert">{issue}</p>
          {/if}
        </div>
        {#if server.status !== 'unknown'}
          <div class="controls">
            {#if server.status !== 'disabled' && server.status !== 'pending'}
              {@const reconnect = t('重新连接 ', 'Reconnect ') + server.name}
              <button
                class="icon"
                title={reconnect}
                aria-label={reconnect}
                disabled={list.stale || !!list.changing}
                onclick={() => void list.refresh({ subtype: 'mcp_reconnect', serverName: server.name })}
              >
                {#if pending?.subtype === 'mcp_reconnect'}
                  <RunIcon state="running" label={t('正在重连', 'Reconnecting')} />
                {:else}
                  <RotateCcw size={15} />
                {/if}
              </button>
            {/if}
            <Switch
              checked={pending?.subtype === 'mcp_toggle'
                ? pending.enabled
                : server.status !== 'disabled'}
              label={t('启用 ', 'Enable ') + server.name}
              disabled={list.stale || (!!list.changing && pending?.subtype !== 'mcp_toggle')}
              busy={pending?.subtype === 'mcp_toggle'}
              onchange={(enabled) =>
                void list.refresh({ subtype: 'mcp_toggle', serverName: server.name, enabled })}
            />
          </div>
        {/if}
        {#if count && open}
          <ul transition:disclose>
            {#each server.tools ?? [] as tool}
              <li>{tool.name}</li>
            {/each}
          </ul>
        {/if}
      </div>
    {:else}
      {#if !issue && (!list.stale || filter)}
        <p class="settings-empty" role="status">
          {filter
            ? t('未找到匹配的服务器。', 'No matching servers.')
            : t('此项目暂无 MCP 服务器。', 'No MCP servers for this project.')}
        </p>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .empty {
    padding-block: 16px;
  }
  .issue {
    color: var(--red);
    font: var(--ui-font);
  }
  .controls,
  .meta,
  .state {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  div.settings-row.server {
    flex-wrap: wrap;
    row-gap: 0;
    padding-block: 12px;
  }
  .details {
    min-width: 0;
    flex: 1;
    overflow-wrap: anywhere;
  }
  .meta {
    margin-top: 3px;
    flex-wrap: wrap;
    gap: 2px 10px;
  }
  .state {
    gap: 6px;
  }
  .state::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--subtle);
  }
  [data-state='connected']::before {
    background: var(--green);
  }
  [data-state='failed']::before {
    background: var(--red);
  }
  [data-state='needs-auth']::before,
  [data-state='pending']::before {
    background: var(--accent);
  }
  .tools {
    padding-inline: 4px;
    gap: 2px;
    border-radius: 5px;
  }
  .tools :global(svg) {
    transition: transform 180ms var(--ease-out);
  }
  .tools[aria-expanded='true'] :global(svg) {
    transform: rotate(90deg);
  }
  ul {
    flex: 0 0 100%;
    margin: 0;
    padding: 8px 12px;
    margin-top: 10px;
    background: var(--bg);
    border-radius: 8px;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(216px, 100%), 1fr));
    gap: 4px 16px;
    color: var(--muted);
    list-style: none;
    overflow-wrap: anywhere;
    font: 12px/20px var(--mono);
    user-select: text;
  }
</style>
