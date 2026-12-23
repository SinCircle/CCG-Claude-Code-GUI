<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { open as pickFiles } from '@tauri-apps/plugin-dialog'
  import {
    Plus,
    Pencil,
    Import,
    Trash2,
    RefreshCw,
    BookOpen,
    FileText,
    Folder,
    UserRound,
    LockKeyhole,
    NotebookText,
  } from 'lucide-svelte'
  import { ui, t } from '../session.svelte'
  import { forgetSystemPrompt } from '../historyPreferences'
  import { disclose, surface } from '../motion'
  import Modal from '../Modal.svelte'
  import RunIcon from '../RunIcon.svelte'
  import { fileError, type FileKind, type ClaudeFile, type Preferences } from './files'
  import SearchBox from './SearchBox.svelte'
  import Switch from './Switch.svelte'
  import Choice from './Choice.svelte'
  import FileEditor from './FileEditor.svelte'
  import Instructions from './Instructions.svelte'

  let {
    kind,
    editing = $bindable(false),
    onsaved,
  }: { kind: FileKind; editing?: boolean; onsaved: () => void } = $props()
  // Keep the edit target stable while the page is open, even during a reconnect.
  const app = untrack(() => ui.app)
  const cwd = untrack(() => (kind === 'prompts' ? '' : app.settingsCwd))
  const projectName = cwd.split(/[\\/]/).filter(Boolean).pop() || cwd
  const skills = $derived(kind === 'skills')
  const prompts = $derived(kind === 'prompts')
  const memory = $derived(kind === 'memory')
  let policyCwd = $state(untrack(() => (kind === 'skills' ? cwd : '')))
  let projectOverride = $state<boolean | null>()
  let memoryTarget = $state<boolean>()
  let prefs = $state.raw<Preferences>()
  const autoMemory = $derived(memoryTarget ?? prefs?.autoMemoryEnabled ?? true)
  let pending = $state(false)
  let writing = $state(false)
  let prefError = $state('')
  let files = $state.raw<ClaudeFile[]>([])
  const personal = $derived(files.find((file) => file.key === 'user/CLAUDE.md'))
  let loading = $state(true)
  let problem = $state('')
  let edit = $state.raw<ClaudeFile | null>()
  let removing = $state.raw<ClaudeFile>()
  let editor = $state.raw<ReturnType<typeof FileEditor>>()
  let filter = $state('')
  let root: HTMLElement
  let origin: string | null = null
  let lastScroll = 0
  const term = $derived(filter.trim().toLowerCase())
  const filtered = $derived(
    files.filter((f) => (f.name + ' ' + (f.description ?? '')).toLowerCase().includes(term)),
  )
  const extra = $derived.by(() => {
    if (!skills) return []
    const loaded: unknown[] = cwd && Array.isArray(app.meta?.skills) ? app.meta.skills : []
    const owned = new Set(files.map((f) => f.name))
    const names = new Set([
      ...loaded.filter((s): s is string => typeof s === 'string'),
      ...Object.keys(prefs?.skillOverrides ?? {}),
    ])
    return [...names].filter((n) => !owned.has(n) && n.toLowerCase().includes(term)).sort()
  })
  const modes = $derived([
    ['', t('继承', 'Inherit')],
    ['on', t('名称和说明', 'Name and description')],
    ['name-only', t('仅名称', 'Name only')],
    ['user-invocable-only', t('仅手动调用', 'Manual only')],
    ['off', t('隐藏', 'Hidden')],
  ])
  function getValue(skill: string | null) {
    if (!prefs) return ''
    if (skill === null) return prefs.autoMemoryEnabled?.toString() ?? ''
    return Object.hasOwn(prefs.skillOverrides, skill) ? prefs.skillOverrides[skill] : ''
  }
  async function readPolicy(scope: string) {
    if (pending) return
    prefError = ''
    pending = true
    try {
      prefs = await invoke<Preferences>('claude_preferences', { cwd: scope })
    } catch (e) {
      prefs = undefined
      prefError = fileError(e)
    } finally {
      policyCwd = scope
      pending = false
    }
  }
  async function choose(skill: string | null, value: string) {
    const previous = getValue(skill)
    if (pending || !prefs || value === previous) return
    pending = true
    writing = true
    prefError = ''
    try {
      prefs = await invoke<Preferences>('set_claude_preference', {
        cwd: policyCwd,
        skill,
        value: value || null,
        original: previous || null,
      })
    } catch (e) {
      prefError = fileError(e)
    } finally {
      pending = false
      writing = false
    }
  }
  async function setMemory(enabled: boolean) {
    memoryTarget = enabled
    try {
      await choose(null, String(enabled))
    } finally {
      memoryTarget = undefined
    }
  }
  async function list() {
    problem = ''
    loading = true
    try {
      files = await invoke<ClaudeFile[]>('list_claude_files', { cwd, kind })
    } catch (e) {
      problem = fileError(e)
    } finally {
      loading = false
    }
  }
  async function importPrompts() {
    if (writing || loading) return
    writing = true
    try {
      const paths = await pickFiles({
        multiple: true,
        filters: [{ name: t('提示词文件', 'Prompt files'), extensions: ['txt', 'md'] }],
      })
      if (!paths?.length) return
      const failures: string[] = []
      for (const path of paths) {
        try {
          await invoke('import_prompt_file', { path })
        } catch (e) {
          failures.push(path.split(/[\\/]/).pop() + ' · ' + fileError(e, true))
        }
      }
      filter = ''
      await list()
      if (failures.length) problem = [problem, ...failures].filter(Boolean).join('\n')
    } catch {
      problem = t('无法打开文件选择器。', 'Could not open the file picker.')
    } finally {
      writing = false
    }
  }
  async function removePrompt() {
    if (!removing || writing) return
    writing = true
    try {
      await invoke('delete_prompt_file', { key: removing.key })
      app.promptFileChanged(removing.key, true)
      forgetSystemPrompt(removing.key)
      await list()
    } catch (e) {
      problem = fileError(e)
    } finally {
      writing = false
      removing = undefined
    }
  }
  function refresh() {
    if (!memory || cwd) void list()
    if (skills || memory) void readPolicy(policyCwd)
    // A pre-existing project preference can take precedence over the personal one.
    // Keep it read-only and independent from the global switch.
    if (memory && cwd)
      void invoke<Preferences>('claude_preferences', { cwd })
        .then((p) => (projectOverride = p.projectMemoryOverride))
        .catch(() => (projectOverride = undefined))
  }
  onMount(refresh)

  export function blocksRestart() {
    return writing || !!removing || memoryTarget !== undefined || !!editor?.blocksRestart()
  }
  export async function canLeave() {
    return !writing && !removing && (!editor || (await editor.canLeave()))
  }
  function open(file: ClaudeFile | null) {
    if (writing) return
    origin = document.activeElement?.getAttribute('aria-label') ?? null
    const scroller = root.closest('.settings-scroll')
    lastScroll = scroller?.scrollTop ?? 0
    editing = true
    edit = file
    if (scroller) scroller.scrollTop = 0
  }
  async function back(saved = false) {
    if (!saved && !(await canLeave())) return
    if (saved && prompts && edit) app.promptFileChanged(edit.key)
    editing = false
    edit = undefined
    if (saved) {
      onsaved()
      filter = ''
      await list()
    }
    await tick()
    if (!root?.isConnected || edit !== undefined) return
    const scroller = root.closest('.settings-scroll')
    if (scroller) scroller.scrollTop = lastScroll
    const target = origin
      ? root.querySelector<HTMLButtonElement>('button[aria-label="' + CSS.escape(origin) + '"]')
      : null
    ;(target ?? root.querySelector('button:enabled'))?.focus({ preventScroll: true })
  }
  export async function escape() {
    if (editor) {
      await back()
      return true
    }
    if (filter) {
      filter = ''
      return true
    }
    return false
  }
  function title(file: ClaudeFile) {
    if (kind !== 'instructions') return file.name
    if (file.scope === 'user') return t('个人指令', 'Personal instructions')
    if (file.scope === 'local') return t('本地指令', 'Local instructions')
    return t('项目指令', 'Project instructions')
  }
  function note(file: ClaudeFile) {
    if (skills || prompts) return file.description
    if (memory) return file.name === 'MEMORY.md' ? t('记忆索引', 'Memory index') : ''
    if (file.scope === 'user') return t('所有项目', 'All projects') + ' · ' + file.name
    if (file.scope === 'local') return t('仅本机', 'Only on this device') + ' · ' + file.name
    return t('项目共享', 'Shared with this project') + ' · ' + file.name
  }
  function icon(file: ClaudeFile) {
    if (skills) return BookOpen
    if (prompts) return FileText
    if (memory) return file.name === 'MEMORY.md' ? NotebookText : FileText
    if (file.scope === 'user') return UserRound
    return file.scope === 'local' ? LockKeyhole : Folder
  }
</script>

{#snippet policy(name: string)}
  <Choice
    label={t('调用方式', 'Visibility') + ' · ' + name}
    value={getValue(name)}
    options={modes}
    disabled={pending || !prefs}
    choose={(v) => choose(name, v)}
  />
{/snippet}

{#snippet row(file: ClaudeFile)}
  {@const Icon = icon(file)}
  {@const label =
    (file.exists ? t('编辑 ', 'Edit ') : t('新建 ', 'Create ')) +
    (file.scope === 'user' && kind === 'instructions' ? title(file) + ' · ' : '') +
    file.name}
  <div class="settings-row file" class:skill={skills} transition:disclose={!prompts || !!term}>
    <button
      class="file-open"
      aria-label={label}
      title={file.description || file.path}
      onclick={() => open(file)}
    >
      <Icon size={17} />
      <span class="summary">
        <span class="settings-label">{title(file)}</span>
        {#if note(file)}<span class="settings-note">{note(file)}</span>{/if}
      </span>
      {#if file.exists}<span class="file-action"><Pencil size={15} /></span>{:else}<span class="new">
          <Plus size={14} />{t('新建', 'Create')}
        </span>{/if}
    </button>
    {#if skills}
      {@render policy(file.name)}
    {:else if prompts}
      {@const remove = t('删除 ', 'Delete ') + file.name}
      <button
        class="file-action"
        aria-label={remove}
        title={remove}
        disabled={writing || loading}
        onclick={() => (removing = file)}
      >
        <Trash2 size={15} />
      </button>
    {/if}
  </div>
{/snippet}

{#snippet error()}
  {#if prefError}
    <div role="alert" class="settings-error">
      {prefError}
      <button class="retry" onclick={() => readPolicy(policyCwd)}>{t('重试', 'Retry')}</button>
    </div>
  {/if}
  {#if problem}<div class="settings-error file-error" role="alert">{problem}</div>{/if}
{/snippet}

{#snippet reload()}
  <button
    class="icon"
    title={t('重新加载', 'Reload')}
    aria-label={t('重新加载', 'Reload')}
    disabled={writing || pending || loading}
    onclick={refresh}
  >
    {#if loading}<RunIcon state="running" label={t('加载', 'Loading')} />{:else}<RefreshCw
        size={15}
      />{/if}
  </button>
{/snippet}

<div bind:this={root}>
  {#if edit !== undefined}
    <div in:surface={'hint'}>
      <FileEditor
        bind:this={editor}
        {kind}
        {cwd}
        file={edit}
        back={() => back()}
        saved={() => back(true)}
      />
    </div>
  {:else if prompts}
    <p class="settings-note">
      {t(
        '悬停在会话标题上，点击出现的箭头。勾选的文件会按顺序追加到默认系统提示词。',
        'Hover over the chat title and click the arrow. Selected files are appended to the default system prompt in order.',
      )}
    </p>
    <div class="settings-toolbar prompt-tools">
      <SearchBox label={t('搜索提示词', 'Search prompts')} bind:value={filter} />
      {@render reload()}
      <button
        class="settings-action secondary"
        disabled={loading || writing}
        title={t(
          '复制 .txt 或 .md 文件，不覆盖同名文件',
          'Copy .txt or .md files without overwriting existing prompts',
        )}
        onclick={importPrompts}
      >
        <Import size={15} />{t('导入', 'Import')}
      </button>
      <button class="settings-action" disabled={loading || writing} onclick={() => open(null)}>
        <Plus size={15} />{t('新建提示词', 'New prompt')}
      </button>
    </div>
    {@render error()}
    <div class:settings-list={filtered.length > 0}>
      {#each filtered as file (file.key)}
        {@render row(file)}
      {:else}
        {#if !loading && !problem}
          <p class="settings-empty">
            {term
              ? t('未找到匹配的提示词。', 'No matching prompts.')
              : t('新建提示词，或导入 .txt、.md 文件。', 'Create a prompt or import .txt or .md files.')}
          </p>
        {/if}
      {/each}
    </div>
  {:else if skills}
    <div class="settings-list">
      <div class="settings-row scope">
        <div>
          <div class="settings-label">{t('技能可见性', 'Skill visibility')}</div>
          <div class="settings-note">
            {policyCwd
              ? t('仅对当前项目的新会话生效。', 'Applies to new chats in this project.')
              : t('适用于所有项目的新会话。', 'Applies to new chats across projects.')}
          </div>
        </div>
        {#if cwd}
          <Choice
            label={t('设置范围', 'Settings scope')}
            options={[
              [cwd, t('当前项目', 'This project')],
              ['', t('全局', 'Global')],
            ]}
            value={policyCwd}
            disabled={pending}
            choose={readPolicy}
          />
        {/if}
      </div>
    </div>
    <div class="settings-toolbar">
      <SearchBox label={t('搜索技能', 'Search skills')} bind:value={filter} />
      {@render reload()}
      <button class="settings-action" disabled={loading} onclick={() => open(null)}>
        <Plus size={15} />{t('新建技能', 'New skill')}
      </button>
    </div>
    {@render error()}
    {#each ['user', 'project'] as scope}
      {@const group = filtered.filter((f) => f.scope === scope)}
      {#if group.length}
        <h2>
          {scope === 'user'
            ? t('个人技能', 'Personal skills')
            : t('项目技能', 'Project skills')}{#if scope === 'project'}<span
              class="settings-context"
              title={cwd}
            >
              · {projectName}
            </span>{/if}
        </h2>
        <div class="settings-list">
          {#each group as file (file.key)}
            {@render row(file)}
          {/each}
        </div>
      {/if}
    {/each}
    {#if extra.length}
      <h2>{t('其他技能', 'Other skills')}</h2>
      <div class="settings-list">
        {#each extra as name (name)}<div class="settings-row skill">
            <span class="settings-label">{name}</span>{@render policy(name)}
          </div>{/each}
      </div>
    {/if}
    {#if !loading && !problem && !extra.length && !filtered.length}
      <p class="settings-empty">
        {term
          ? t('未找到匹配的技能', 'No matching skills')
          : t('尚无个人或项目技能。', 'No personal or project skills yet.')}
      </p>
    {/if}
  {:else}
    {#if memory}
      <div class="settings-list">
        <div class="settings-row auto-memory">
          <div>
            <div class="settings-label">{t('自动记忆', 'Auto memory')}</div>
            <div class="settings-note">
              {t(
                '全局设置，记忆按项目分别保存。',
                'Set the default for all projects. Each project keeps its own notes.',
              )}
            </div>
            {#if prefs && projectOverride != null && projectOverride !== autoMemory}
              <div class="override settings-note" title={cwd}>
                {projectName} · {projectOverride
                  ? t('此项目的配置已单独开启自动记忆。', 'Project settings keep auto memory on.')
                  : t('此项目的配置已单独关闭自动记忆。', 'Project settings keep auto memory off.')}
              </div>
            {/if}
          </div>
          {#if prefs}
            <Switch
              label={t('自动记忆', 'Auto memory')}
              checked={autoMemory}
              busy={memoryTarget !== undefined}
              disabled={pending && memoryTarget === undefined}
              onchange={setMemory}
            />
          {:else if pending}<RunIcon state="running" label={t('加载', 'Loading')} />{/if}
        </div>
      </div>
    {:else if personal && !problem}
      <Instructions path={personal.path} />
    {/if}
    {@render error()}
    {#if !memory || cwd}
      <div class="settings-toolbar">
        <h2>
          {memory ? t('项目记忆', 'Project notes') : t('指令文件', 'Instruction files')}{#if cwd}<span
              class="settings-context"
              title={cwd}
            >
              · {projectName}
            </span>{/if}
        </h2>
        {@render reload()}
        {#if memory && !problem}
          <button
            class="settings-action"
            aria-label={t('新建记忆', 'New note')}
            disabled={loading}
            onclick={() => open(null)}
          >
            <Plus size={15} />{t('新建记忆', 'New note')}
          </button>
        {/if}
      </div>
      {#if files.length}
        <div class="settings-list">
          {#each files as file (file.key)}{@render row(file)}{/each}
        </div>
      {/if}
    {/if}
    {#if !cwd}
      <p class="settings-note hint">
        {memory
          ? t(
              '打开已信任的项目后，可查看和编辑它的记忆文件。',
              'Open a trusted project to view and edit its memory files.',
            )
          : t(
              '打开已信任的项目后，可编辑项目指令。',
              'Open a trusted project to edit project instructions.',
            )}
      </p>
    {/if}
  {/if}
</div>

{#if removing}
  <Modal
    title={t('删除提示词？', 'Delete prompt?')}
    cancel={() => {
      if (!writing) removing = undefined
    }}
  >
    <p class="settings-note">
      {t('将「' + removing.name + '」移至回收站。', 'Move “' + removing.name + '” to the Recycle Bin.')}
    </p>
    {#snippet actions()}
      <button class="secondary" disabled={writing} onclick={() => (removing = undefined)}>
        {t('取消', 'Cancel')}
      </button>
      <button class="primary danger" disabled={writing} onclick={removePrompt}>
        {t('删除', 'Delete')}
      </button>
    {/snippet}
  </Modal>
{/if}

<style>
  div.settings-error.file-error {
    white-space: pre-line;
  }
  @container settings (max-width: 400px) {
    .prompt-tools {
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .prompt-tools :global(.filter) {
      flex: 1 0 100%;
    }
  }
  .hint {
    margin-top: 16px;
  }
  .retry {
    text-decoration: underline;
    padding-inline: 3px;
  }
  div.override.settings-note {
    margin-top: 4px;
    color: var(--accent-text);
  }
  div.settings-row.file {
    padding-block: 4px;
    gap: 5px;
  }
  button.file-open {
    flex: 1;
    min-width: 0;
    gap: 12px;
    padding-block: 6px;
    text-align: left;
    white-space: normal;
    background: transparent;
  }
  .file-open > :global(svg),
  .new,
  .file-action {
    color: var(--muted);
  }
  .file-action {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 31px;
    height: 31px;
    border-radius: 8px;
    transition:
      opacity 130ms var(--ease-out),
      color 130ms var(--ease-out),
      background-color 130ms var(--ease-out);
  }
  .file-action:hover {
    color: var(--ink);
    background: var(--hover);
  }
  @media (hover: hover) {
    .file:not(:hover, :has(:focus-visible)) .file-action {
      opacity: 0;
    }
  }
  .summary {
    flex: 1;
    min-width: 0;
  }
  .summary span {
    display: block;
  }
  .summary .settings-note {
    display: -webkit-box;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .new {
    display: flex;
    align-items: center;
    gap: 4px;
    font: var(--ui-font);
    font-weight: 500;
    flex: none;
  }
  div.settings-row.skill {
    padding-block: 5px;
    min-height: 50px;
  }
  @container settings (max-width:440px) {
    .skill .file-open > :global(svg:first-child) {
      display: none;
    }
    button.file-open {
      gap: 9px;
    }
  }
</style>
