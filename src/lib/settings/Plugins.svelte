<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte'
  import { open } from '@tauri-apps/plugin-dialog'
  import {
    ArrowUpCircle,
    Blocks,
    ChevronRight,
    FolderOpen,
    Plus,
    Puzzle,
    RotateCw,
    Store,
    Trash2,
  } from 'lucide-svelte'
  import { t, ui } from '../session.svelte'
  import Modal from '../Modal.svelte'
  import RunIcon from '../RunIcon.svelte'
  import Segmented from '../Segmented.svelte'
  import Toast from '../Toast.svelte'
  import PageActions from './PageActions.svelte'
  import SearchBox from './SearchBox.svelte'
  import Switch from './Switch.svelte'
  import {
    pluginLibraryFor,
    releasePluginLibrary,
    scopeOf,
    type PluginChange,
    type PluginTab,
    type Scope,
  } from './pluginLibrary.svelte'

  let { heading, initialSearch = '' }: { heading: Snippet<[Snippet?]>; initialSearch?: string } =
    $props()
  const app = untrack(() => ui.app)
  const library = untrack(() => pluginLibraryFor(app.settingsCwd))
  const tabs = $derived([
    { value: 'list', label: t('已安装', 'Installed') },
    { value: 'catalog', label: t('发现', 'Discover') },
    { value: 'markets', label: t('插件市场', 'Marketplaces') },
  ] as const)
  const scopes = $derived([
    { value: 'user', label: t('个人', 'User') },
    { value: 'project', label: t('项目', 'Project') },
    { value: 'local', label: t('仅本地', 'Local') },
  ] as const)
  const scopeName = (scope?: string) =>
    scopes.find((s) => s.value === scope)?.label ?? t('受管理', 'Managed')
  const labels = $derived({
    install: t('安装插件', 'Install plugin'),
    uninstall: t('卸载插件', 'Uninstall plugin'),
    addMarket: t('添加市场', 'Add marketplace'),
    removeMarket: t('移除市场', 'Remove marketplace'),
    update: t('更新插件', 'Update plugin'),
    updateMarket: t('更新市场', 'Update marketplace'),
    enable: t('启用', 'Enable'),
    disable: t('停用', 'Disable'),
  })
  let query = $state(untrack(() => initialSearch))
  let limit = $state(36)
  let expanded = $state('')
  let reloading = $state(false)
  let success = $state('')
  let draft = $state<PluginChange>()
  let origin = $state('')
  const markets = $derived(library.tab === 'markets')
  const catalog = $derived(library.tab === 'catalog')
  const filter = $derived(query.trim().toLowerCase())
  const plugins = $derived(
    filter ? library.plugins.filter((p) => p.search.includes(filter)) : library.plugins,
  )
  const sources = $derived(
    library.markets.filter((m) => [m.name, m.source].join(' ').toLowerCase().includes(filter)),
  )
  const changing = $derived(library.changing)
  const locked = $derived(!!changing || reloading)
  const trouble = $derived.by(() => {
    const messages: Record<string, string> = {
      missing: t('未找到 Claude Code。', 'Claude Code was not found.'),
      unsupported: t(
        '当前 Claude Code 不支持此操作，请更新后重试。',
        'Update Claude Code to use this action.',
      ),
      invalid_source: t(
        '请填写 GitHub 仓库、HTTPS 地址或选择本地市场目录。',
        'Enter a GitHub repository, HTTPS URL or local marketplace directory.',
      ),
      invalid_plugin: t('请输入「插件名@市场名」。', 'Use the format plugin@marketplace.'),
      invalid_scope: t('请打开对应项目后重试。', 'Open the matching project and try again.'),
      timeout: t(
        'Claude Code 响应超时，请刷新后重试。',
        'Claude Code timed out. Refresh and try again.',
      ),
      busy: t('另一项插件操作正在进行。', 'Another plugin change is in progress.'),
      too_large: t('插件目录过大，请按名称安装。', 'The catalog is too large. Install by name.'),
      command_required: t(
        '此插件需要确认安装命令，请在 Claude Code 终端中查看并确认。',
        'Review the required installation command in the Claude Code terminal.',
      ),
      reload_partial: t(
        '部分插件加载失败，请检查 Claude Code 的插件设置。',
        'Some plugins failed to load. Check the Claude Code plugin settings.',
      ),
      failed: t('操作失败，请刷新后重试。', 'The operation failed. Refresh and try again.'),
    }
    return messages[library.problem] || library.problem
  })
  export function busy() {
    return locked
  }
  onMount(() => {
    void library.load('list')
    return () => releasePluginLibrary(library)
  })
  $effect(() => {
    if (!success) return
    const timer = window.setTimeout(() => (success = ''), 2000)
    return () => clearTimeout(timer)
  })
  $effect(() => {
    void filter
    limit = 36
  })

  function select(tab: PluginTab) {
    if (locked || tab === library.tab) return
    query = ''
    expanded = ''
    limit = 36
    void library.load(tab)
  }
  function edit(action: PluginChange['action'], target = '', scope: Scope = 'user', source = '') {
    library.problem = ''
    success = ''
    origin = source
    draft = { action, target, scope }
  }
  function cancel() {
    if (!locked) {
      draft = undefined
      library.problem = ''
    }
  }
  async function chooseFolder() {
    try {
      const folder = await open({ directory: true, multiple: false })
      if (folder && draft?.action === 'addMarket') draft.target = folder
    } catch (e) {
      library.problem = String(e)
    }
  }
  async function apply(op: PluginChange) {
    if (locked || library.loading) return
    const request = { ...op, target: op.target.trim() }
    const result = await library.change(request)
    if (!result) return
    draft = undefined
    if (!result.current && op.action !== 'addMarket' && op.action !== 'updateMarket')
      app.pluginsChanged(op.scope === 'user' || op.action === 'removeMarket')
    success = result.current
      ? t('已是最新版本', 'Already up to date')
      : {
          enable: t('已启用', 'Enabled'),
          disable: t('已停用', 'Disabled'),
          install: t('已安装', 'Installed'),
          update: t('已更新', 'Updated'),
          uninstall: t('已卸载', 'Uninstalled'),
          addMarket: t('已添加市场', 'Marketplace added'),
          removeMarket: t('已移除市场', 'Marketplace removed'),
          updateMarket: t('已更新市场', 'Marketplace updated'),
        }[op.action]
  }
  async function reload() {
    if (locked || !app.canReloadPlugins) return
    reloading = true
    library.problem = ''
    try {
      await app.reloadPlugins()
      success = t('已重新加载插件', 'Plugins reloaded')
    } catch (e) {
      library.problem = e instanceof Error ? e.message : String(e)
    } finally {
      reloading = false
    }
  }
</script>

{#if success}<Toast kind="success" message={success} />{/if}
{#snippet buttons()}
  <PageActions
    label={t('刷新', 'Refresh')}
    loading={library.loading && !changing}
    disabled={locked}
    refresh={() => void library.load(library.tab, true)}
  >
    <button
      class="settings-action"
      disabled={locked || library.loading}
      onclick={() => edit(markets ? 'addMarket' : 'install')}
    >
      <Plus size={15} />{markets ? labels.addMarket : labels.install}
    </button>
  </PageActions>
{/snippet}
{@render heading(buttons)}
{#if app.pluginsPending}
  <div class="pending settings-note" role="status">
    {app.canReloadPlugins
      ? t('重新加载以在当前会话中应用更改。', 'Reload to apply changes to this chat.')
      : t('当前任务结束后可重新加载插件。', 'Reload plugins when the current task finishes.')}
    <button class="settings-action" disabled={locked || !app.canReloadPlugins} onclick={reload}>
      {reloading ? t('加载中…', 'Reloading…') : t('重新加载', 'Reload')}
    </button>
  </div>
{/if}
<div class="settings-toolbar plugin-bar">
  <Segmented label={t('插件视图', 'Plugin view')} options={tabs} value={library.tab} onchange={select} />
  <SearchBox
    label={markets
      ? t('搜索市场', 'Search marketplaces')
      : t('搜索插件和 Mod', 'Search plugins and mods')}
    bind:value={query}
  />
</div>
{#if trouble && !draft}
  <div class="settings-error" role="alert">{trouble}</div>
{/if}
{#snippet iconAction(op: PluginChange, remove = false, version = '')}
  {@const label = labels[op.action] + ' · ' + op.target}
  {@const active =
    changing?.action === op.action && changing.target === op.target && changing.scope === op.scope}
  <button
    class="icon"
    class:remove
    title={version ? t('更新到 ', 'Update to ') + version : label}
    aria-label={label}
    disabled={locked || library.loading}
    onclick={() => (remove ? edit(op.action, op.target, op.scope) : void apply(op))}
  >
    {#if active}<RunIcon state="running" {label} />
    {:else if remove}<Trash2 size={15} />
    {:else if op.action === 'updateMarket'}<RotateCw size={15} />
    {:else}<ArrowUpCircle size={16} class="available" />{/if}
  </button>
{/snippet}
{#if library.loading && !plugins.length && !sources.length}
  <div class="settings-empty" role="status">
    <RunIcon state="running" label={t('加载中', 'Loading')} />
  </div>
{:else if markets && sources.length}
  <div class="settings-list">
    {#each sources as item (item.name)}
      <div class="settings-row collection-row">
        <Store size={16} class="row-icon" />
        <div class="row-copy">
          <div class="identity">
            <span class="settings-label ellipsis" title={item.name}>{item.name}</span>
            {#if scopeOf(item.scope)}<span class="settings-note">{scopeName(item.scope)}</span>{/if}
          </div>
          {#if item.source}<span class="settings-note ellipsis" title={item.source}>
              {item.source}
            </span>{/if}
        </div>
        {#if !item.scope || scopeOf(item.scope)}
          {@render iconAction({ action: 'updateMarket', target: item.name })}
          {@render iconAction(
            { action: 'removeMarket', target: item.name, scope: scopeOf(item.scope) },
            true,
          )}
        {:else}<span class="settings-note">{scopeName(item.scope)}</span>{/if}
      </div>
    {/each}
  </div>
{:else if !markets && plugins.length}
  <div class="settings-list">
    {#each plugins.slice(0, limit) as plugin (plugin.key)}
      {@const description = plugin.description || ''}
      {@const open = expanded === plugin.key}
      {@const source = plugin.builtin
        ? t('内置', 'Built-in')
        : plugin.market === 'skills-dir'
          ? t('技能目录', 'Skills folder')
          : plugin.market}
      {@const scope = !catalog && !plugin.builtin ? scopeName(plugin.scope) : ''}
      {@const version = plugin.version && plugin.version !== 'unknown' ? plugin.version : ''}
      {@const available =
        plugin.removable && (!library.loading || changing?.action === 'update')
          ? plugin.updateVersion
          : undefined}
      {@const hint = catalog ? source : plugin.builtin ? source : plugin.scope !== 'user' ? scope : ''}
      {@const toggling =
        changing?.target === plugin.id &&
        changing.scope === plugin.scope &&
        (changing.action === 'enable' || changing.action === 'disable')}
      <div class="settings-row collection-row plugin-row" class:open>
        <button
          type="button"
          class="plugin-name"
          aria-expanded={open}
          title={plugin.id}
          onclick={() => (expanded = open ? '' : plugin.key)}
        >
          {#if plugin.isMod}<Blocks size={16} class="row-icon" />{:else}<Puzzle
              size={16}
              class="row-icon"
            />{/if}
          <span class="row-copy">
            <span class="identity">
              <span class="settings-label ellipsis">{plugin.name}</span>
              {#if plugin.hasErrors}<span class="issue">{t('加载失败', 'Load failed')}</span>
              {:else if hint}<span class="settings-note ellipsis">{hint}</span>{/if}
              <ChevronRight size={14} class="disclosure" />
            </span>
            {#if catalog && !open && description}
              <span class="settings-note ellipsis">{description}</span>
            {/if}
          </span>
        </button>
        {#if catalog}
          <button
            class="settings-action"
            disabled={locked || library.loading}
            onclick={() => edit('install', plugin.id, 'user', plugin.source || plugin.market)}
          >
            {t('安装', 'Install')}
          </button>
        {:else if library.preview}
          <span class="waiting" aria-hidden="true"></span>
        {:else if plugin.editable}
          <div class="controls">
            {#if available}
              {@render iconAction(
                { action: 'update', target: plugin.id, scope: plugin.scope },
                false,
                available,
              )}
            {/if}
            <Switch
              checked={toggling ? changing?.action === 'enable' : !!plugin.enabled}
              label={labels.enable + ' · ' + plugin.name + ' · ' + scopeName(plugin.scope)}
              disabled={(locked || library.loading) && !toggling}
              busy={toggling}
              onchange={(enabled) =>
                void apply({
                  action: enabled ? 'enable' : 'disable',
                  target: plugin.id,
                  scope: plugin.scope,
                })}
            />
          </div>
        {:else}<span class="settings-note">
            {plugin.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled')}
          </span>{/if}
        {#if open}
          <div class="details settings-note">
            {#if description}<div>{description}</div>{/if}
            <div class="metadata">
              <span>
                {[
                  plugin.isMod ? 'Mod' : '',
                  source,
                  available ? version + ' → ' + available : version,
                  scope,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {#if !catalog && plugin.removable}
                {@render iconAction(
                  { action: 'uninstall', target: plugin.id, scope: plugin.scope },
                  true,
                )}
              {/if}
            </div>
          </div>
        {/if}
      </div>
    {/each}
  </div>
  {#if plugins.length > limit}
    <button class="more" onclick={() => (limit += 36)}>
      {t('显示更多', 'Show more')} · {limit} / {plugins.length}
    </button>
  {/if}
{:else if !trouble}
  <div class="settings-empty">
    {filter
      ? t('没有匹配项', 'No matches')
      : markets
        ? t('还没有添加插件市场', 'No additional marketplaces')
        : catalog
          ? t('暂无可安装的插件', 'No plugins available')
          : t('还没有安装插件', 'No plugins installed')}
    {#if !filter}
      <button class="settings-action" onclick={() => (catalog ? select('markets') : select('catalog'))}>
        {catalog ? t('管理市场', 'Manage marketplaces') : t('发现插件', 'Discover plugins')}
      </button>
    {/if}
  </div>
{/if}

{#if draft}
  {@const installing = draft.action === 'install'}
  {@const adding = draft.action === 'addMarket'}
  {@const removing = draft.action === 'removeMarket'}
  {@const danger = removing || draft.action === 'uninstall'}
  <Modal title={labels[draft.action]} {cancel}>
    <div class="dialog-fields">
      {#if adding || (installing && !origin)}
        <div class="target">
          <input
            bind:value={draft.target}
            disabled={locked}
            spellcheck="false"
            aria-label={adding ? t('市场来源', 'Marketplace source') : t('插件标识', 'Plugin ID')}
            placeholder={adding
              ? t('所有者/仓库、HTTPS 地址或本地路径', 'owner/repo, HTTPS URL or path')
              : 'plugin@marketplace'}
          />
          {#if adding}
            <button
              class="icon"
              disabled={locked}
              aria-label={t('选择本地市场', 'Choose local marketplace')}
              onclick={chooseFolder}
            >
              <FolderOpen size={16} />
            </button>
          {/if}
        </div>
      {:else}
        <div class="settings-label">{draft.target}</div>
        {#if origin}<div class="settings-note">{origin}</div>{/if}
      {/if}
      {#if library.cwd && (adding || installing || removing)}
        <div class="scope" inert={locked}>
          <Segmented
            label={t('作用范围', 'Scope')}
            options={scopes}
            value={draft.scope || 'user'}
            onchange={(value) => {
              if (draft) draft.scope = value
            }}
          />
          <span class="settings-note" title={library.cwd}>
            {draft.scope === 'project'
              ? t('项目成员共享', 'Shared project settings')
              : draft.scope === 'local'
                ? t('仅对我在此项目中生效', 'Just you in this project')
                : t('适用于所有项目', 'All projects')}
            {#if draft.scope !== 'user'}
              · {library.cwd.split(/[\\/]/).filter(Boolean).at(-1)}{/if}
          </span>
        </div>
      {/if}
      <div class="settings-note">
        {#if removing}
          {t(
            '移除市场可能同时卸载来自该市场的插件，并删除其配置、凭据和数据。',
            'Removing this marketplace may uninstall its plugins and delete their settings, credentials and data.',
          )}
        {:else if danger}
          {t(
            '将从所选范围卸载插件并保留插件数据。',
            'The plugin will be uninstalled. Its saved data will be kept.',
          )} · {scopeName(draft.scope)}
        {:else if adding}
          {t('只添加你信任的插件市场。', 'Only add marketplaces you trust.')}
        {:else}
          {t(
            '插件和 Mod 可以运行本机代码，请确认你信任此来源。',
            'Plugins and mods can run local code. Install only from sources you trust.',
          )}
        {/if}
      </div>
      {#if trouble}<div class="settings-error" role="alert">{trouble}</div>{/if}
    </div>
    {#snippet actions()}
      <button class="secondary" disabled={locked} onclick={cancel}>{t('取消', 'Cancel')}</button>
      <button
        class="primary"
        class:danger
        disabled={locked || !draft?.target.trim()}
        onclick={() => draft && apply(draft)}
      >
        {#if locked}<RunIcon state="running" label={t('处理中', 'Working')} />{/if}
        {installing
          ? t('安装', 'Install')
          : adding
            ? t('添加', 'Add')
            : removing
              ? t('移除', 'Remove')
              : t('卸载', 'Uninstall')}
      </button>
    {/snippet}
  </Modal>
{/if}

<style>
  .plugin-bar {
    flex-wrap: wrap;
    row-gap: 10px;
  }
  .plugin-bar :global(.filter) {
    flex: 0 1 228px;
  }
  .pending,
  .controls,
  .identity,
  .target {
    display: flex;
    align-items: center;
  }
  .pending {
    gap: 12px;
    justify-content: space-between;
    margin: 0 0 12px;
  }
  .identity {
    gap: 9px;
    min-width: 0;
    align-items: baseline;
  }
  .identity .settings-label {
    flex: 0 1 auto;
    min-width: 0;
  }
  .identity .settings-note {
    font: var(--meta-font);
    min-width: 0;
    max-width: 57%;
  }
  div.settings-row.collection-row.plugin-row {
    flex-wrap: wrap;
    row-gap: 0;
    padding-block: 4px;
  }
  button.plugin-name {
    flex: 1;
    min-width: 0;
    text-align: left;
    gap: var(--row-gap);
    min-height: 44px;
    padding-block: 6px;
    background: transparent;
  }
  .plugin-name .identity {
    align-items: center;
    gap: 7px;
  }
  .plugin-name:focus-visible {
    outline-offset: -2px;
  }
  .open .plugin-name .settings-label {
    white-space: normal;
    text-overflow: clip;
  }
  .plugin-name .identity .settings-note {
    margin-top: 0;
    max-width: 42%;
  }
  .plugin-name :global(.disclosure) {
    color: var(--subtle);
    transition: transform 150ms var(--ease-out);
  }
  .open :global(.disclosure) {
    transform: rotate(90deg);
  }
  .details {
    flex: 0 0 100%;
    min-width: 0;
    padding: 0 0 10px calc(16px + var(--row-gap));
    user-select: text;
  }
  .metadata {
    font: var(--meta-font);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .metadata span {
    min-width: 0;
  }
  .metadata .remove {
    margin-right: 1px;
  }
  .details div + .metadata {
    margin-top: 5px;
  }
  .waiting {
    width: 32px;
    height: 8px;
    background: var(--hover);
    border-radius: 4px;
  }
  .controls :global(.available) {
    color: var(--accent-text);
  }
  @media (hover: hover) {
    .collection-row:not(.plugin-row, :hover, :focus-within) .remove {
      opacity: 0;
    }
  }
  .controls {
    flex: none;
  }
  .remove:hover,
  .issue {
    color: var(--red);
  }
  .issue {
    font: var(--meta-font);
  }
  .more {
    display: flex;
    margin: 12px auto 0;
    font: var(--meta-font);
    color: var(--muted);
    padding: 6px 12px;
    border-radius: 8px;
  }
  .dialog-fields,
  .scope {
    display: grid;
    gap: 12px;
  }
  .dialog-fields {
    padding-top: 8px;
  }
  .scope {
    gap: 5px;
  }
  .target {
    gap: 6px;
  }
  .target input {
    flex: 1;
    min-width: 0;
    font: var(--ui-font);
    padding: 8px 10px;
    background: var(--bg);
    border-radius: 9px;
    border: 1px solid var(--line);
    user-select: text;
  }
  @container settings (max-width: 565px) {
    .plugin-bar :global(.filter) {
      flex: 1 0 100%;
    }
    .collection-row:not(.plugin-row) .identity {
      display: grid;
      gap: 0;
    }
    .collection-row:not(.plugin-row) .identity .settings-note {
      max-width: 100%;
    }
  }
  @container settings (max-width: 400px) {
    .plugin-row :global(.row-icon) {
      display: none;
    }
    .details {
      padding-left: 0;
    }
  }
</style>
