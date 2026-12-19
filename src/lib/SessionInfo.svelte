<script lang="ts">
  import {
    ChevronDown,
    ChevronRight,
    Gauge,
    History,
    ListChecks,
    RefreshCw,
    Server,
    SquareSlash,
  } from 'lucide-svelte'
  import { count, modelName } from './claude'
  import { ui, t } from './session.svelte'

  let { mcp }: { mcp: boolean } = $props()
  const app = $derived(ui.app)
  const usage = $derived(app.usage.usage)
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
</script>

<div class="session-info">
  {#if mcp}
    <div class="heading">
      <h3>{t('MCP 服务器', 'MCP servers')}</h3>
      <button
        class="icon"
        title={t('刷新服务器状态', 'Refresh server status')}
        aria-label={t('刷新服务器状态', 'Refresh server status')}
        disabled={app.mcpBusy}
        onclick={() => app.show('mcp')}
      >
        <RefreshCw size={14} class={app.mcpBusy ? 'spin' : ''} />
      </button>
    </div>
    {#each app.mcp as server (server.name)}
      <section class="server">
        <div class="server-line">
          <strong>{server.name}</strong>
          <span class="state">
            {states[server.status] || t('状态未知', 'Unknown status')}
          </span>
        </div>
        {#if server.error}
          <p>{typeof server.error === 'string' ? server.error : server.error.message}</p>
        {/if}
        {#if server.tools?.length}
          <details>
            <summary>
              <span class="caret"><ChevronDown size={13} /></span>
              {server.tools.length}
              {t('个工具', server.tools.length === 1 ? 'tool' : 'tools')}
            </summary>
            <ul>
              {#each server.tools as tool}
                <li>{tool.name}</li>
              {/each}
            </ul>
          </details>
        {/if}
      </section>
    {:else}
      <div class="empty" role="status">
        <Server size={22} />
        {app.mcpBusy
          ? t('正在读取服务器状态…', 'Checking servers…')
          : t('暂无 MCP 服务器', 'No MCP servers')}
      </div>
    {/each}
  {:else}
    <dl class="identity">
      <dt>{t('工作目录', 'Working directory')}</dt>
      <dd>{app.cwd}</dd>
      {#if app.id}
        <dt>{t('会话 ID', 'Session ID')}</dt>
        <dd>{app.id}</dd>
      {/if}
    </dl>
    <dl class="stats">
      <div>
        <dt>Claude Code</dt>
        <dd>{app.info?.version || '…'}</dd>
      </div>
      <div>
        <dt>{t('模型', 'Model')}</dt>
        <dd>
          {modelName(app.actualModel || app.model || app.meta.model || '') || t('默认', 'Default')}
        </dd>
      </div>
      {#if usage}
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
        <div>
          <dt>{t('CLI 估算费用', 'CLI cost estimate')}</dt>
          <dd>${Number(app.usage.total_cost_usd || 0).toFixed(4)}</dd>
        </div>
      {/if}
    </dl>
    <div class="links">
      {#each links as link}
        {@const Icon = link.icon}
        <button class="entry" data-action={link.id} onclick={() => app.show(link.id)}>
          <Icon size={15} />
          <span>{link.label}</span>
          <ChevronRight size={14} />
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .session-info {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
    padding: 10px max(10px, (100% - var(--width)) / 2) 20px;
    font-size: 13px;
  }
  .heading,
  .server-line,
  .stats div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .heading {
    align-items: center;
    margin: 0 1px 4px 9px;
  }
  h3,
  .identity dt,
  .state,
  summary {
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
  }
  .server {
    padding: 9px;
  }
  .server + .server {
    border-top: 1px solid var(--line);
  }
  strong {
    font-weight: 500;
  }
  .state {
    white-space: nowrap;
  }
  p {
    color: var(--muted);
    line-height: 1.6;
    white-space: pre-wrap;
    margin-top: 4px;
  }
  summary {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    padding: 5px 0;
  }
  summary:hover {
    color: var(--ink);
  }
  .caret {
    display: inline-flex;
  }
  details:not([open]) .caret {
    transform: rotate(-90deg);
  }
  ul {
    list-style: none;
    padding: 0 0 0 18px;
    margin: 0;
    font: 12px/1.9 var(--mono);
  }
  .empty {
    margin: auto;
    display: grid;
    justify-items: center;
    gap: 9px;
    color: var(--muted);
  }
  dl,
  dd {
    margin: 0;
  }
  .identity {
    padding: 8px 9px 16px;
  }
  .identity dd {
    font: 12px/1.65 var(--mono);
    margin-top: 3px;
  }
  .identity dd + dt {
    margin-top: 13px;
  }
  .stats {
    border-block: 1px solid var(--line);
    padding: 9px;
  }
  .stats div {
    padding: 6px 0;
  }
  .stats dt {
    flex: none;
    color: var(--muted);
  }
  .stats dd {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .links {
    margin-top: 10px;
  }
  .entry {
    width: 100%;
    padding: 8px 9px;
    gap: 9px;
    text-align: left;
    color: var(--muted);
  }
  .entry span {
    flex: 1;
    color: var(--ink);
  }
</style>
