<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { ArrowUpRight, Blocks, Eye, Pencil, Plus, Trash2, Webhook } from 'lucide-svelte'
  import { ui, t } from '../session.svelte'
  import Modal from '../Modal.svelte'
  import Segmented from '../Segmented.svelte'
  import RunIcon from '../RunIcon.svelte'
  import Toast from '../Toast.svelte'
  import Choice from './Choice.svelte'
  import PageActions from './PageActions.svelte'
  import SearchBox from './SearchBox.svelte'
  import SectionBar from './SectionBar.svelte'
  import HookEditor from './HookEditor.svelte'
  import {
    events,
    hookRows,
    editableKind,
    kindLabels,
    type HookSettings,
    type HookScope,
    type HookRow,
    type PluginHooks,
    type HookChange,
  } from './hookRules'

  let { heading, openPlugins }: { heading: Snippet<[Snippet?]>; openPlugins: (id?: string) => void } =
    $props()
  const app = untrack(() => ui.app)
  const cwd = untrack(() => app.settingsCwd)
  const scopes = $derived(
    (
      [
        { value: 'user', label: t('个人', 'User') },
        { value: 'project', label: t('项目', 'Project') },
        { value: 'local', label: t('仅本地', 'Local') },
      ] as const
    ).slice(0, cwd ? 3 : 1),
  )
  type Tab = 'all' | HookScope | 'plugins'
  const tabs = $derived([
    { value: 'all', label: t('全部', 'All') },
    ...scopes,
    { value: 'plugins', label: t('插件', 'Plugins') },
  ] as const)
  let tab = $state<Tab>('all')
  let query = $state('')
  let loading = $state(true)
  let pluginsLoading = $state(true)
  let saving = $state(false)
  let success = $state(false)
  let problem = $state('')
  let failed = $state.raw<Partial<Record<HookScope, string>>>({})
  let configs = $state.raw<Partial<Record<HookScope, HookSettings>>>({})
  let plugins = $state.raw<PluginHooks[]>([])
  let pluginError = $state(false)
  let edit = $state.raw<{ scope: HookScope; row?: HookRow }>()
  let deletion = $state.raw<{ scope: HookScope; row: HookRow }>()
  let view = $state.raw<HookRow>()
  const locked = $derived(!!(app.managedHooks?.only || app.managedHooks?.disabled))
  const writable = $derived(scopes.filter((s) => !!configs[s.value]))
  const selected = $derived(
    tab === 'all' ? writable[0]?.value : writable.find((s) => s.value === tab)?.value,
  )
  const off = $derived(
    app.managedHooks?.disabled ??
      configs.local?.disabled ??
      configs.project?.disabled ??
      configs.user?.disabled,
  )
  const q = $derived(query.trim().toLowerCase())
  const kindName = (kind: string) => (editableKind(kind) ? t(...kindLabels[kind]) : kind)
  const matches = (row: HookRow, scope = '') =>
    [
      row.index.event,
      events[row.index.event],
      row.matcher,
      row.action.type,
      kindName(row.action.type),
      row.summary,
      row.action.command,
      row.action.prompt,
      scope,
    ]
      .join(' ')
      .toLowerCase()
      .includes(q)
  const groups = $derived(
    scopes
      .map((s) => ({
        ...s,
        config: configs[s.value],
        rows: hookRows(configs[s.value]?.hooks).filter((r) => matches(r, s.label)),
      }))
      .filter(
        (g) =>
          tab === g.value ||
          (tab === 'all' && (g.rows.length || failed[g.value] || (!q && g.config?.disabled != null))),
      ),
  )
  const shared = $derived(
    tab === 'all'
      ? (app.managedHooks?.events ?? []).filter((event) =>
          [event, events[event]].join(' ').toLowerCase().includes(q),
        )
      : [],
  )
  const supplied = $derived(
    tab === 'plugins' || tab === 'all'
      ? plugins
          .flatMap((plugin) =>
            plugin.sources.map((source) => ({
              ...plugin,
              file: source.file,
              rows: hookRows(source.hooks).filter((r) => matches(r, plugin.id)),
              modules: source.modules.filter((file) =>
                [plugin.id, file, 'mod'].join(' ').toLowerCase().includes(q),
              ),
            })),
          )
          .filter((g) => g.modules.length || g.rows.length)
      : [],
  )
  const modeOptions = $derived([
    ['inherit', t('继承', 'Inherit'), t('移除此范围的覆盖设置', 'Remove the override at this scope')],
    [
      'enable',
      t('启用', 'Enabled'),
      t('允许执行 Hook，仍受更高优先级设置约束', 'Allow hooks, subject to higher-priority settings'),
    ],
    [
      'disable',
      t('停用', 'Disabled'),
      t('停用所有非托管 Hook，保留配置', 'Disable non-managed hooks without deleting them'),
    ],
  ])
  function message(e: unknown) {
    const messages: Record<string, string> = {
      conflict: t(
        'Hook 已被其他程序修改，请刷新后重试。',
        'Hooks changed elsewhere. Refresh before saving.',
      ),
      invalid_settings: t(
        '配置文件格式有误，已保留原文件。',
        'Invalid settings. The file was left unchanged.',
      ),
      invalid_hook: t('请检查 Hook 的类型、内容和参数。', 'Check the hook type and its parameters.'),
      too_large: t('配置文件过大。', 'The settings file is too large.'),
      read_failed: t('无法读取配置文件。', 'Could not read the settings file.'),
    }
    return (
      messages[String(e)] || t('无法访问此范围的配置文件。', 'Could not access settings for this scope.')
    )
  }
  export function busy() {
    return saving || !!edit || !!deletion || !!view
  }
  onMount(() => {
    void refresh()
  })
  $effect(() => {
    if (!success) return
    const timer = window.setTimeout(() => (success = false), 1600)
    return () => clearTimeout(timer)
  })
  async function refresh() {
    loading = pluginsLoading = true
    problem = ''
    pluginError = false
    void invoke<PluginHooks[]>('plugin_request', { cwd, request: { action: 'hookSources' } })
      .then((rows) => (plugins = Array.isArray(rows) ? rows : []))
      .catch(() => {
        pluginError = true
        plugins = []
      })
      .finally(() => (pluginsLoading = false))
    const data: typeof configs = {}
    const errors: typeof failed = {}
    await Promise.all(
      scopes.map(async ({ value: scope }) => {
        try {
          data[scope] = await invoke<HookSettings>('hook_settings', { cwd, scope })
        } catch (e) {
          errors[scope] = message(e)
        }
      }),
    )
    configs = data
    failed = errors
    loading = false
  }
  function cancel() {
    if (saving) return
    problem = ''
    edit = deletion = view = undefined
  }
  async function change(scope: HookScope, change: HookChange) {
    const config = configs[scope]
    if (saving || locked || !config) return
    saving = true
    problem = ''
    try {
      const updated = await invoke<HookSettings>('change_hook', {
        cwd,
        scope,
        revision: config.revision,
        change,
      })
      configs = { ...configs, [scope]: updated }
      if (change.action === 'save' && !edit?.row) {
        query = ''
        if (tab !== 'all') tab = scope
      }
      edit = deletion = undefined
      success = true
    } catch (e) {
      problem = message(e)
    } finally {
      saving = false
    }
  }
</script>

{#if success}<Toast kind="success" message={t('已保存', 'Saved')} />{/if}
{#snippet actions()}
  <PageActions
    label={t('刷新', 'Refresh')}
    loading={loading || pluginsLoading}
    disabled={saving}
    refresh={() => void refresh()}
  >
    {#if tab === 'plugins'}
      <button class="settings-action" onclick={() => openPlugins()}>
        {t('管理插件', 'Manage plugins')}
      </button>
    {:else}
      <button
        class="settings-action"
        disabled={saving || loading || locked || !selected}
        onclick={() => {
          if (selected) {
            problem = ''
            edit = { scope: selected }
          }
        }}
      >
        <Plus size={15} />{t('新建 Hook', 'New hook')}
      </button>
    {/if}
  </PageActions>
{/snippet}
{@render heading(actions)}
<div class="settings-toolbar hook-bar">
  <Segmented
    label={t('来源', 'Source')}
    options={tabs}
    value={tab}
    onchange={(value) => {
      tab = value
      query = ''
      problem = ''
    }}
  />
  <SearchBox label={t('搜索 Hooks', 'Search hooks')} bind:value={query} />
</div>
{#if locked || off}
  <p class="settings-note policy" role="status">
    {locked
      ? t('组织策略限制了自定义 Hook。', 'Your organization restricts custom hooks.')
      : t('当前设置已停用非托管 Hook。', 'Non-managed hooks are disabled by the current settings.')}
  </p>
{/if}
{#if problem && !edit && !deletion}<p class="settings-error" role="alert">{problem}</p>{/if}

{#snippet entries(rows: HookRow[], scope?: HookScope)}
  {#each rows as row}
    {@const event = row.index.event}
    {@const writableRow =
      scope && !locked && editableKind(row.action.type) && Object.hasOwn(events, event)}
    {@const name = event + (row.matcher ? ' · ' + row.matcher : '')}
    <div class="settings-row collection-row">
      <Webhook size={16} class="row-icon" />
      <button
        class="row-copy inspect"
        disabled={saving}
        onclick={() => {
          problem = ''
          if (scope && writableRow) edit = { scope, row }
          else view = row
        }}
      >
        <span class="identity">
          <span class="settings-label ellipsis" title={events[event] ? t(events[event], event) : event}>
            {event}
          </span>
          <span class="kind">{kindName(row.action.type)}</span>
          {#if row.matcher}<span class="settings-note ellipsis" title={row.matcher}>
              {row.matcher}
            </span>{/if}
        </span>
        <span class="settings-note ellipsis" title={row.summary}>{row.summary}</span>
      </button>
      {#if scope && writableRow}
        <button
          class="icon"
          title={t('编辑', 'Edit')}
          aria-label={t('编辑 ', 'Edit ') + name}
          disabled={saving}
          onclick={() => {
            problem = ''
            edit = { scope, row }
          }}
        >
          <Pencil size={15} />
        </button>
        <button
          class="icon remove"
          title={t('删除', 'Delete')}
          aria-label={t('删除 ', 'Delete ') + name}
          disabled={saving}
          onclick={() => {
            problem = ''
            deletion = { scope, row }
          }}
        >
          <Trash2 size={15} />
        </button>
      {:else}
        <button
          class="icon"
          title={t('查看', 'View')}
          aria-label={t('查看 ', 'View ') + name}
          onclick={() => (view = row)}
        >
          <Eye size={15} />
        </button>
      {/if}
    </div>
  {/each}
{/snippet}

{#if loading}
  <div class="settings-empty"><RunIcon state="running" label={t('加载中', 'Loading')} /></div>
{:else}
  {#each groups as group (group.value)}
    {@const config = group.config}
    <SectionBar
      label={group.label}
      context={group.value === 'user' ? '' : cwd.split(/[\\/]/).filter(Boolean).at(-1)}
      title={group.value === 'user'
        ? '~/.claude/settings.json'
        : cwd + '/.claude/settings' + (group.value === 'local' ? '.local' : '') + '.json'}
    >
      {#if config}
        <Choice
          label={group.label + ' Hooks'}
          value={config.disabled == null ? 'inherit' : config.disabled ? 'disable' : 'enable'}
          options={modeOptions}
          disabled={locked || saving}
          choose={(mode) => void change(group.value, { action: 'policy', mode })}
        />
      {/if}
    </SectionBar>
    {#if failed[group.value]}<div class="settings-error" role="alert">{failed[group.value]}</div>
    {:else if group.rows.length}<div class="settings-list">
        {@render entries(group.rows, group.value)}
      </div>
    {:else}<p class="settings-empty">
        {q ? t('没有匹配项', 'No matches') : t('此范围还没有 Hook', 'No hooks in this scope')}
      </p>{/if}
  {/each}
  {#if shared.length}
    <SectionBar label={t('组织管理', 'Managed')} />
    <div class="settings-list">
      {#each shared as event}
        <div class="settings-row collection-row">
          <Webhook size={16} class="row-icon" />
          <span class="settings-label ellipsis">{event}</span>
          <span class="settings-note">{t('只读', 'Read only')}</span>
        </div>
      {/each}
    </div>
  {/if}
  {#each supplied as group}
    {@const source =
      scopes.find((s) => s.value === group.scope)?.label ??
      (group.scope === 'managed' ? t('组织管理', 'Managed') : group.scope)}
    <SectionBar
      label={group.id}
      context={[source, group.enabled ? t('插件', 'Plugin') : t('插件已停用', 'Plugin disabled')]
        .filter(Boolean)
        .join(' · ')}
      title={group.file}
    >
      <button
        class="icon"
        aria-label={t('管理插件 · ', 'Manage plugin · ') + group.id}
        title={t('管理插件', 'Manage plugin')}
        onclick={() => openPlugins(group.id)}
      >
        <ArrowUpRight size={16} />
      </button>
    </SectionBar>
    <div class="settings-list">
      {@render entries(group.rows)}
      {#each group.modules as file}
        <div class="settings-row collection-row">
          <Blocks size={16} class="row-icon" />
          <div class="row-copy">
            <span class="settings-label">Mod</span>
            <span class="settings-note ellipsis" title={file}>{file}</span>
          </div>
        </div>
      {/each}
    </div>
  {/each}
  {#if tab === 'all' || tab === 'plugins'}
    {#if pluginError}
      <div class="settings-error" role="alert">
        {t('无法读取插件 Hook，请检查 Claude Code。', 'Could not read plugin hooks. Check Claude Code.')}
      </div>
    {:else if !groups.length && !shared.length && !supplied.length}
      <div class="settings-empty">
        {#if pluginsLoading}<RunIcon state="running" label={t('加载中', 'Loading')} />
        {:else if q}{t('没有匹配项', 'No matches')}
        {:else if tab === 'plugins'}{t('暂无插件提供的 Hook', 'No plugin hooks')}
        {:else}{t('尚未配置 Hook', 'No hooks configured')}{/if}
      </div>
    {/if}
  {/if}
{/if}

{#if edit}
  {#key edit}
    <HookEditor
      row={edit.row}
      initial={edit.scope}
      scopes={writable}
      {saving}
      error={problem}
      {cancel}
      submit={(scope, rule) => void change(scope, { action: 'save', index: edit?.row?.index, ...rule })}
    />
  {/key}
{:else if deletion}
  <Modal title={t('删除 Hook？', 'Delete hook?')} {cancel}>
    <p class="settings-label">
      {deletion.row.index.event} · {scopes.find((s) => s.value === deletion?.scope)?.label}
    </p>
    <p class="settings-note">{deletion.row.summary}</p>
    {#if problem}<p class="settings-error" role="alert">{problem}</p>{/if}
    {#snippet actions()}
      <button class="secondary" disabled={saving} onclick={cancel}>{t('取消', 'Cancel')}</button>
      <button
        class="primary danger"
        disabled={saving}
        onclick={() =>
          deletion && change(deletion.scope, { action: 'delete', index: deletion.row.index })}
      >
        {t('删除', 'Delete')}
      </button>
    {/snippet}
  </Modal>
{:else if view}
  <Modal wide title={view.index.event} {cancel}>
    {#if view.matcher}<span class="settings-note">{view.matcher}</span>{/if}
    <pre>{JSON.stringify(view.action, null, 2)}</pre>
    {#snippet actions()}<button class="secondary" onclick={cancel}>
        {t('关闭', 'Close')}
      </button>{/snippet}
  </Modal>
{/if}

<style>
  .hook-bar {
    flex-wrap: wrap;
    row-gap: 9px;
  }
  .hook-bar :global(.filter) {
    flex: 0 1 200px;
  }
  .policy {
    margin: 8px 0;
  }
  .inspect {
    padding: 0;
    text-align: left;
    justify-content: stretch;
    gap: 2px;
    grid-template-columns: minmax(0, 1fr);
  }
  .inspect:hover {
    background: transparent;
  }
  .identity {
    display: flex;
    align-items: baseline;
    gap: 9px;
    min-width: 0;
  }
  .kind {
    font: var(--meta-font);
    color: var(--muted);
    flex: none;
  }
  .remove:hover {
    color: var(--red);
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: 12px/1.6 var(--mono);
    user-select: text;
  }
  @container settings (max-width:615px) {
    .hook-bar :global(.filter) {
      flex: 1 0 100%;
    }
  }
  @container settings (max-width:435px) {
    .hook-bar :global(.seg button) {
      padding-inline: 5px;
    }
    .settings-row :global(.row-icon) {
      display: none;
    }
  }
</style>
