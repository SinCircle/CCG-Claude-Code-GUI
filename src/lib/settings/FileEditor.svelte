<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { ArrowLeft, CircleAlert } from 'lucide-svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { t } from '../session.svelte'
  import { surface } from '../motion'
  import { fileError, type FileKind, type ClaudeFile } from './files'
  import Modal from '../Modal.svelte'
  import Choice from './Choice.svelte'
  import RunIcon from '../RunIcon.svelte'

  let {
    kind,
    cwd,
    file,
    back,
    saved,
  }: {
    kind: FileKind
    cwd: string
    file: ClaudeFile | null
    back: () => void
    saved: () => void
  } = $props()
  const skill = $derived(kind === 'skills')
  const prompt = $derived(kind === 'prompts')
  const form = $derived.by(() => {
    switch (kind) {
      case 'prompts':
        return {
          section: t('系统提示词', 'System prompts'),
          title: t('新建提示词', 'New prompt'),
          name: t('提示词名称', 'Prompt name'),
          hint: t('默认保存为 .txt，也可以使用 .md 扩展名。', 'Saved as .txt unless you specify .md.'),
        }
      case 'skills':
        return {
          section: t('技能', 'Skills'),
          title: t('新建技能', 'New skill'),
          name: t('技能名称', 'Skill name'),
          hint: t('名称仅限小写字母、数字和短横线。', 'Use lowercase letters, digits and hyphens.'),
        }
      case 'memory':
        return {
          section: t('记忆', 'Memory'),
          title: t('新建记忆', 'New note'),
          name: t('文件名.md', 'File name.md'),
          hint: t(
            '保存为项目记忆目录下的 Markdown 文件。',
            'Saved as Markdown in this project’s memory directory.',
          ),
        }
      case 'instructions':
        return { section: 'CLAUDE.md', title: 'CLAUDE.md' }
    }
  })
  const heading = $derived(file?.name ?? form.title)
  const project = $derived(cwd.split(/[\\/]/).filter(Boolean).pop() || cwd)
  const context = $derived.by(() => {
    if (prompt) return ''
    if (kind === 'memory') return project
    if (!file && cwd) return ''
    if (!file || file.scope === 'user') return t('个人', 'Personal')
    return project + ' · ' + (file.scope === 'local' ? t('仅本机', 'Local') : t('项目共享', 'Shared'))
  })
  const initial = untrack(() => (kind === 'skills' && !file ? '---\ndescription: \n---\n\n' : ''))
  let name = $state('')
  let scope = $state(untrack(() => (cwd ? 'project' : 'user')))
  const filename = $derived.by(() => {
    const base = name.trim()
    if (skill || !base) return base
    if (prompt) return /\.(txt|md)$/i.test(base) ? base : base + '.txt'
    return base.replace(/\.md$/i, '') + '.md'
  })
  const key = $derived(file?.key ?? scope + '/' + filename)
  const valid = $derived(
    !!file ||
      (skill
        ? /^[a-z0-9-]{1,64}$/.test(filename)
        : filename.length > 3 && !filename.startsWith('.') && !/[\\/:*?"<>|]/.test(filename)),
  )
  let original = $state<string | null>(null)
  let content = $state(initial)
  let loading = $state(untrack(() => !!file?.exists))
  let failed = $state(false)
  let saving = $state(false)
  let asking = $state<(discard: boolean) => void>()
  let error = $state('')
  let editor = $state<HTMLTextAreaElement>()
  let field = $state<HTMLInputElement>()
  let returnButton = $state<HTMLButtonElement>()
  const dirty = $derived(content !== (original ?? initial) || !!name)
  const ready = $derived(
    !loading &&
      !failed &&
      !saving &&
      valid &&
      dirty &&
      ((!prompt && original !== null) || (!!content.trim() && content !== initial)),
  )
  onMount(async () => {
    const origin = document.activeElement
    if (file?.exists) {
      try {
        original = await invoke<string>('read_claude_file', { cwd, kind, key })
        content = original
      } catch (e) {
        failed = true
        error = fileError(e)
      } finally {
        loading = false
      }
    }
    // A slow read must not steal focus from the navigation or another editor.
    await tick()
    if (document.activeElement === origin || document.activeElement === document.body)
      (field ?? editor ?? returnButton)?.focus({ preventScroll: true })
  })

  export function blocksRestart() {
    return saving || !!asking || dirty
  }
  export async function canLeave() {
    if (saving || asking) return false
    if (!dirty) return true
    // The native dialog restores focus to the control focused before showModal().
    const target = field && (!name || !valid) ? field : editor
    target?.focus({ preventScroll: true })
    return new Promise<boolean>((resolve) => (asking = resolve))
  }
  function answer(discard: boolean) {
    asking?.(discard)
    asking = undefined
  }
  async function save() {
    if (!ready || asking) return
    saving = true
    error = ''
    try {
      await invoke('save_claude_file', { cwd, kind, key, original, content })
      saved()
    } catch (e) {
      error = fileError(e, !file)
    } finally {
      saving = false
    }
    if (error) {
      await tick()
      ;(field ?? editor)?.focus({ preventScroll: true })
    }
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (
      !e.defaultPrevented &&
      !e.isComposing &&
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === 's'
    ) {
      e.preventDefault()
      void save()
    }
  }}
/>
<div class="editor">
  <div class="trail">
    <button
      class="back"
      aria-label={t('返回列表', 'Back to list')}
      title={t('返回列表', 'Back to list') + ' · Esc'}
      bind:this={returnButton}
      onclick={back}
      disabled={saving}
    >
      <ArrowLeft size={15} />{form.section}
    </button>
    {#if context}
      <span class="slash" aria-hidden="true">/</span>
      <span class="ellipsis" title={context}>{context}</span>
    {/if}
    <span class="changes" role="status" class:dirty>
      {dirty ? t('未保存', 'Unsaved') : ''}
    </span>
    <button
      class="primary save"
      disabled={!ready}
      title="Ctrl+S"
      aria-keyshortcuts="Control+S"
      aria-busy={saving}
      onclick={save}
    >
      {#if saving}<RunIcon state="running" label={t('保存', 'Save')} />{:else}{t('保存', 'Save')}{/if}
    </button>
  </div>
  <h1 id="settings-title" title={heading}>{heading}</h1>

  {#if file}
    <p class="path" title={file.path}><bdi dir="ltr">{file.path}</bdi></p>
  {:else}
    <div class="fields">
      <input
        aria-label={t('名称', 'Name')}
        aria-describedby="name-hint"
        aria-invalid={!!name && !valid}
        placeholder={form.name}
        bind:this={field}
        disabled={saving}
        bind:value={name}
        maxlength={skill ? 64 : 120}
        spellcheck="false"
        onkeydown={(e) => {
          if (e.key === 'Enter' && !e.isComposing && valid) {
            e.preventDefault()
            editor?.focus()
          }
        }}
      />
      {#if skill && cwd}
        <Choice
          label={t('文件位置', 'File location')}
          value={scope}
          disabled={saving}
          options={[
            ['project', t('项目共享', 'Shared project')],
            ['user', t('个人', 'Personal')],
          ]}
          choose={(v) => (scope = v)}
        />
      {/if}
    </div>
    <p id="name-hint" class:invalid={!!name && !valid}>
      {#if !skill && name && !valid}
        {t('请使用有效的文件名。', 'Enter a valid file name.')}
      {:else}
        {form.hint}
      {/if}
      {#if skill}
        {t('在 description 中说明使用场景。', 'Describe when to use it in the description field.')}
      {/if}
    </p>
  {/if}
  {#if error}
    <p class="settings-error" role="alert" in:surface={'hint'}>
      <CircleAlert size={15} />{error}
    </p>
  {/if}
  {#if !failed}
    <div class="sheet" aria-busy={loading}>
      {#if loading}
        <RunIcon state="running" label={t('读取', 'Loading')} />
      {:else}
        <textarea
          aria-label={heading}
          bind:this={editor}
          bind:value={content}
          readonly={saving}
          spellcheck="false"
          placeholder={prompt
            ? t('输入系统提示词…', 'Enter a system prompt…')
            : t('输入 Markdown 内容…', 'Write in Markdown…')}></textarea>
      {/if}
    </div>
  {/if}
</div>

{#if asking}
  <Modal title={t('放弃未保存的修改？', 'Discard unsaved changes?')} cancel={() => answer(false)}>
    <div class="settings-note">{file?.name || filename || form.title}</div>
    {#snippet actions()}
      <button class="secondary" onclick={() => answer(false)}>{t('继续编辑', 'Keep editing')}</button>
      <button class="primary danger" onclick={() => answer(true)}>
        {t('放弃修改', 'Discard changes')}
      </button>
    {/snippet}
  </Modal>
{/if}

<style>
  .editor {
    display: flex;
    flex-direction: column;
    height: 100cqh;
    min-width: 0;
  }
  .trail,
  .fields {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: none;
  }
  .trail {
    font: var(--ui-font);
    color: var(--muted);
    margin: 0 0 12px -8px;
    gap: 7px;
  }
  .back {
    height: 32px;
    padding: 0 8px;
  }
  .slash {
    color: color-mix(in srgb, var(--ink) 28%, transparent);
  }
  h1 {
    min-width: 0;
    flex: none;
    font-size: 23px;
    font-weight: 550;
    line-height: 1.35;
    letter-spacing: -0.02em;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    user-select: text;
  }
  .changes {
    margin-left: auto;
    text-align: right;
    min-width: 50px;
    flex: none;
    color: var(--muted);
    font: var(--meta-font);
    opacity: 0;
    transition: opacity 160ms var(--ease-out);
  }
  .dirty {
    opacity: 1;
  }
  .save.primary {
    height: 32px;
    min-width: 68px;
    padding: 0 14px;
    border-radius: 8px;
    font: var(--ui-font);
    font-weight: 500;
    transition:
      background-color 165ms var(--ease-out),
      color 165ms var(--ease-out);
  }
  .save.primary:disabled {
    color: var(--muted);
    background: var(--hover);
    opacity: 1;
  }
  .path,
  #name-hint {
    margin-top: 7px;
    font: var(--ui-font);
    color: var(--muted);
  }
  /* Keep the file and its containing folder in view when the root is long. */
  .path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
    user-select: text;
    flex: none;
  }
  .fields {
    margin-top: 16px;
  }
  input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    font: var(--ui-font);
  }
  input,
  .sheet {
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--panel);
    transition: border-color 160ms var(--ease-out);
  }
  input:focus,
  .sheet:focus-within {
    border-color: color-mix(in srgb, var(--ink) 28%, var(--bg));
  }
  input[aria-invalid='true'] {
    border-color: var(--red);
  }
  #name-hint.invalid {
    color: var(--red);
  }
  .editor .settings-error {
    margin: 12px 0 0;
    display: flex;
    align-items: baseline;
    gap: 7px;
  }
  .settings-error :global(svg) {
    align-self: flex-start;
    margin-top: 3px;
  }
  .sheet {
    display: grid;
    place-items: center;
    flex: 1;
    min-height: 160px;
    min-width: 0;
    margin-top: 18px;
    border-radius: 10px;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  }
  textarea {
    display: block;
    width: 100%;
    height: 100%;
    padding: 16px 18px;
    resize: none;
    user-select: text;
    font: 13px/1.75 var(--mono);
    tab-size: 2;
    border-radius: inherit;
  }
  @container settings (max-width: 430px) {
    h1 {
      font-size: 20px;
    }
    textarea {
      padding: 12px;
    }
    .save.primary {
      min-width: 58px;
      padding: 0 10px;
    }
    .fields {
      flex-wrap: wrap;
    }
    input {
      flex-basis: 128px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .changes,
    .save.primary,
    input,
    .sheet {
      transition: none;
    }
  }
</style>
