<script lang="ts">
  import {
    ChevronRight,
    Folder,
    Gauge,
    History,
    ListChecks,
    RefreshCw,
    Server,
    SquareSlash,
  } from 'lucide-svelte'
  import { count, modelName } from './claude'
  import { ui, t } from './session.svelte'
  import RunIcon from './RunIcon.svelte'
  import Copy from './fold/Copy.svelte'

  let { mcp }: { mcp: boolean } = $props()
  const app = $derived(ui.app)
  const usage = $derived(app.usage.usage)
  const version = $derived(app.info?.version.replace(/\s*\(Claude Code\)\s*$/i, '') || '…')
  const model = $derived(
    modelName(app.actualModel || app.model || app.meta.model || '') || t('默认', 'Default'),
  )
  const links = $derived([
    { id: 'context', label: t('上下文', 'Context usage'), icon: Gauge },
    { id: 'mcp', label: t('MCP 服务器', 'MCP servers'), icon: Server },
    { id: 'tasks', label: t('任务', 'Tasks'), icon: ListChecks },
    { id: 'rewind', label: t('回退', 'Rewind'), icon: History },
    { id: 'commands', label: t('命令与技能', 'Commands and skills'), icon: SquareSlash },
  ] as const)
  const states = $derived<Record<string, string>>({
    failed: t('未连接', 'Disconnected'),
    connected: t('已连接', 'Connected'),
    pending: t('连接中', 'Connecting'),
    'needs-auth': t('需要登录', 'Sign-in needed'),
    disabled: t('已停用', 'Disabled'),
  })
  const servers = $derived(
    app.mcp.map((server) => {
      const tools = Array.isArray(server.tools) ? server.tools : undefined
      const status = Object.hasOwn(states, server.status) ? states[server.status] : ''
      const message = typeof server.error === 'string' ? server.error : server.error?.message
      const issue =
        typeof message === 'string' && message.trim()
          ? message.trim()
          : !status || server.status === 'failed'
            ? t('Claude Code 未提供详细原因。', 'Claude Code did not provide further details.')
            : ''
      return {
        name: server.name,
        status: status || t('状态未知', 'Unknown'),
        pending: server.status === 'pending',
        tools,
        issue,
      }
    }),
  )
</script>

{#snippet serverLine(server: (typeof servers)[number])}
  <span class="ellipsis name" title={server.name}>{server.name}</span>
  <span class="tool-count">
    {#if server.tools}
      <span
        aria-label={server.tools.length + t(' 个工具', server.tools.length === 1 ? ' tool' : ' tools')}
      >
        {server.tools.length}
      </span>
    {:else}—{/if}
  </span>
  <span class="state">
    {#if server.pending}<RunIcon state="running" label={server.status} />
    {:else}{server.status}{/if}
  </span>
  {#if server.issue || server.tools?.length}
    <span class="side-chevron"><ChevronRight size={13} /></span>
  {/if}
{/snippet}

{#snippet identifier(label: string, text: string)}
  <div class="identifier" data-copy-block>
    <code title={label}>{text}</code>
    <span class="copy"><Copy {text} lang={app.lang} /></span>
  </div>
{/snippet}

<div class="session-info">
  {#if mcp}
    <div class="heading server-line">
      <h3>{t('服务器', 'Servers')} <span>{servers.length}</span></h3>
      <span class="tool-count">{t('工具', 'Tools')}</span>
      <span class="state">{t('状态', 'Status')}</span>
      <button
        class="icon"
        title={t('刷新服务器状态', 'Refresh server status')}
        aria-label={t('刷新服务器状态', 'Refresh server status')}
        disabled={app.mcpBusy}
        onclick={() => app.show('mcp')}
      >
        {#if app.mcpBusy}<RunIcon state="running" label={t('刷新中', 'Refreshing')} />
        {:else}<RefreshCw size={14} />{/if}
      </button>
    </div>
    {#each servers as server (server.name)}
      {#if server.issue || server.tools?.length}
        <details class="server">
          <summary class="server-line side-row">{@render serverLine(server)}</summary>
          <div class="content">
            {#if server.issue}<p>{server.issue}</p>{/if}
            {#if server.tools?.length}
              <ul>
                {#each server.tools as tool}
                  <li>{tool.name}</li>
                {/each}
              </ul>
            {/if}
          </div>
        </details>
      {:else}
        <div class="server server-line">{@render serverLine(server)}</div>
      {/if}
    {:else}
      {#if !app.mcpBusy}
        <div class="empty" role="status">
          <Server size={22} />{t('暂无 MCP 服务器', 'No MCP servers')}
        </div>
      {/if}
    {/each}
  {:else}
    <h3 class="heading">{t('运行环境', 'Environment')}</h3>
    <dl class="stats">
      <div>
        <dt>{t('模型', 'Model')}</dt>
        <dd>{model}</dd>
      </div>
      <div>
        <dt>Claude Code</dt>
        <dd>{version}</dd>
      </div>
    </dl>
    {#if usage}
      <h3 class="heading">{t('用量', 'Usage')}</h3>
      <dl class="stats">
        <div>
          <dt>{t('本轮输入 / 输出', 'Turn input / output')}</dt>
          <dd>{count(usage.input_tokens || 0)} / {count(usage.output_tokens || 0)} tokens</dd>
        </div>
        <div>
          <dt>{t('缓存读取 / 写入', 'Cache read / write')}</dt>
          <dd>
            {count(usage.cache_read_input_tokens || 0)} / {count(usage.cache_creation_input_tokens || 0)}
          </dd>
        </div>
        {#if app.usage.total_cost_usd != null}
          <div>
            <dt>{t('CLI 估算费用', 'CLI cost estimate')}</dt>
            <dd>${Number(app.usage.total_cost_usd).toFixed(4)}</dd>
          </div>
        {/if}
      </dl>
    {/if}
    <div class="links">
      {#each links as link}
        {@const Icon = link.icon}
        <button class="entry side-row" data-action={link.id} onclick={() => app.show(link.id)}>
          <Icon size={15} />
          <span class="label">{link.label}</span>
          <span class="side-chevron inspect"><ChevronRight size={13} /></span>
        </button>
      {/each}
      <details class="identity">
        <summary class="entry side-row">
          <Folder size={15} />
          <span class="label">
            {app.id
              ? t('工作目录与会话 ID', 'Working directory and session ID')
              : t('工作目录', 'Working directory')}
          </span>
          <span class="side-chevron"><ChevronRight size={13} /></span>
        </summary>
        <div class="content">
          {@render identifier(t('工作目录', 'Working directory'), app.cwd)}
          {#if app.id}{@render identifier(t('会话 ID', 'Session ID'), app.id)}{/if}
        </div>
      </details>
    </div>
  {/if}
</div>

<style>
  .session-info {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
    scrollbar-gutter: stable;
    padding: 16px max(12px, (100% - var(--width)) / 2) 24px;
    font: var(--ui-font);
    font-variant-numeric: tabular-nums;
  }
  .heading {
    margin: 0 0 4px;
    padding: 4px 8px;
    font-size: 12px;
    font-weight: var(--heading-weight);
    color: var(--muted);
  }
  .heading h3 {
    font: inherit;
  }
  .heading h3 span {
    margin-inline-start: 4px;
    font-weight: 400;
  }
  .server-line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 40px 86px 14px;
    align-items: center;
    gap: 8px;
    padding: 7px 8px;
  }
  .server-line:lang(zh) {
    grid-template-columns: minmax(0, 1fr) 36px 52px 14px;
  }
  .heading.server-line {
    padding-block: 4px;
    font-size: 12px;
  }
  .heading .icon {
    justify-self: center;
    width: 26px;
    height: 26px;
    margin-block: -3px;
  }
  .tool-count,
  .state {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }
  .tool-count {
    text-align: center;
  }
  .state {
    display: flex;
    justify-content: end;
  }
  summary {
    cursor: pointer;
    list-style: none;
    border-radius: 7px;
    transition: background-color 130ms ease;
  }
  details[open] > summary {
    background: color-mix(in srgb, var(--hover) 68%, transparent);
  }
  details[open] .name {
    font-weight: 500;
  }
  .content {
    border-left: 1px solid var(--line);
    margin: 4px 8px 12px 15px;
    padding: 0 0 0 15px;
    user-select: text;
  }
  p {
    padding: 4px 0;
    white-space: pre-wrap;
    color: var(--muted);
  }
  ul {
    padding: 0;
    margin: 0;
    list-style: none;
  }
  li,
  code {
    font: 12px/20px var(--mono);
  }
  li {
    padding-block: 2px;
  }
  .empty {
    display: grid;
    align-content: center;
    justify-items: center;
    height: calc(100% - 32px);
    gap: 9px;
    color: var(--muted);
  }
  dl,
  dd {
    margin: 0;
  }
  .stats {
    margin-bottom: 16px;
  }
  .stats div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    padding: 5px 8px;
  }
  .stats dt {
    flex: none;
    color: var(--muted);
  }
  .stats dd {
    text-align: end;
  }
  .links {
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }
  .entry {
    display: flex;
    width: 100%;
    align-items: center;
    padding: 7px 8px;
    gap: 8px;
    text-align: left;
    color: var(--muted);
  }
  .label {
    flex: 1;
    color: var(--ink);
  }
  .identifier {
    position: relative;
    padding-block: 3px;
  }
  .identifier code {
    display: block;
  }
  .copy {
    position: absolute;
    inset: 0 auto auto -29px;
    background: var(--bg);
    padding-right: 3px;
    opacity: 0;
    pointer-events: none;
  }
  .identifier:is(:hover, :focus-within) .copy {
    opacity: 1;
    pointer-events: auto;
  }
</style>
