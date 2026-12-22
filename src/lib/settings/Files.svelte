<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import {
    Plus,
    Pencil,
    RefreshCw,
    BookOpen,
    FileText,
    Folder,
    UserRound,
    LockKeyhole,
    NotebookText,
  } from 'lucide-svelte'
  import { ui, t } from '../session.svelte'
  import { surface } from '../motion'
  import RunIcon from '../RunIcon.svelte'
  import { fileError, type FileKind, type ClaudeFile, type Preferences } from './files'
  import SearchBox from './SearchBox.svelte'
  import Switch from './Switch.svelte'
  import Choice from './Choice.svelte'
  import FileEditor from './FileEditor.svelte'
  import Instructions from './Instructions.svelte'

  let { kind, editing = $bindable(false) }: { kind: FileKind; editing?: boolean } = $props()
  // Keep the edit target stable while the page is open, even during a reconnect.
  const app = untrack(() => ui.app)
  const cwd = app.settingsCwd
  const projectName = cwd.split(/[\\/]/).filter(Boolean).pop() || cwd
  const skills = $derived(kind === 'skills')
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
    return writing || memoryTarget !== undefined || !!editor?.blocksRestart()
  }
  export async function canLeave() {
    return !writing && (!editor || (await editor.canLeave()))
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
    editing = false
    edit = undefined
    if (saved) {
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
    if (skills) return file.description
    if (memory) return file.name === 'MEMORY.md' ? t('记忆索引', 'Memory index') : ''
    if (file.scope === 'user') return t('所有项目', 'All projects') + ' · ' + file.name
    if (file.scope === 'local') return t('仅本机', 'Only on this device') + ' · ' + file.name
    return t('项目共享', 'Shared with this project') + ' · ' + file.name
  }
  function icon(file: ClaudeFile) {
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
    (file.scope === 'user' && !skills ? title(file) + ' · ' : '') +
    file.name}
  <div class="settings-row file">
    <button class="file-open" aria-label={label} title={file.path} onclick={() => open(file)}>
      <Icon size={17} />
      <span class="summary">
        <span class="settings-label">{title(file)}</span>
        {#if note(file)}<span class="settings-note">{note(file)}</span>{/if}
      </span>
      {#if file.exists}<Pencil size={15} />{:else}<span class="new">
          <Plus size={14} />{t('新建', 'Create')}
        </span>{/if}
    </button>
  </div>
{/snippet}

{#snippet error()}
  {#if prefError}
    <div role="alert" class="settings-error">
      {prefError}
      <button class="retry" onclick={() => readPolicy(policyCwd)}>{t('重试', 'Retry')}</button>
    </div>
  {/if}
  {#if problem}<div class="settings-error" role="alert">{problem}</div>{/if}
{/snippet}

{#snippet reload()}
  <button
    class="icon"
    title={t('重新加载', 'Reload')}
    aria-label={t('重新加载', 'Reload')}
    disabled={pending || loading}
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
            <div class="settings-row skill">
              <button
                class="file-open"
                aria-label={t('编辑 ', 'Edit ') + file.name}
                title={file.description || file.path}
                onclick={() => open(file)}
              >
                <BookOpen size={16} />
                <span class="summary">
                  <span class="settings-label">{file.name}</span>
                  {#if file.description}<span class="settings-note">{file.description}</span>{/if}
                </span>
                <Pencil size={14} />
              </button>
              {@render policy(file.name)}
            </div>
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

<style>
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
  }
  .file-open {
    flex: 1;
    display: flex;
    align-items: center;
    text-align: left;
    white-space: normal;
    min-width: 0;
    gap: 12px;
    margin-inline: -11px;
    padding: 11px;
    border-radius: 9px;
  }
  .file-open :global(svg),
  .new {
    color: var(--muted);
  }
  .file-open:hover :global(svg) {
    color: var(--ink);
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
  .skill .file-open {
    gap: 10px;
    padding-block: 9px;
  }
  .skill .file-open :global(svg:last-child) {
    opacity: 0;
    transition: opacity 140ms var(--ease-out);
  }
  .skill .file-open:is(:hover, :focus-visible) :global(svg:last-child) {
    opacity: 1;
  }
  @container settings (max-width:440px) {
    .skill .file-open :global(svg:first-child) {
      display: none;
    }
    .settings-row.skill {
      gap: 6px;
    }
    .file-open {
      margin-inline: -7px;
      padding-inline: 7px;
      gap: 9px;
    }
  }
</style>
