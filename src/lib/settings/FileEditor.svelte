<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { ArrowLeft, CircleAlert } from 'lucide-svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { t } from '../session.svelte'
  import { surface } from '../motion'
  import { fileError, type FileKind, type ClaudeFile } from './files'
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
  const section = $derived(
    skill ? t('技能', 'Skills') : kind === 'memory' ? t('记忆', 'Memory') : 'CLAUDE.md',
  )
  const project = $derived(cwd.split(/[\\/]/).filter(Boolean).pop() || cwd)
  const context = $derived.by(() => {
    if (kind === 'memory') return project
    if (!file && cwd) return ''
    if (!file || file.scope === 'user') return t('个人', 'Personal')
    return project + ' · ' + (file.scope === 'local' ? t('仅本机', 'Local') : t('项目共享', 'Shared'))
  })
  const initial = untrack(() => (kind === 'skills' && !file ? '---\ndescription: \n---\n\n' : ''))
  let name = $state('')
  let scope = $state(untrack(() => (cwd ? 'project' : 'user')))
  const filename = $derived(
    skill || !name.trim() ? name.trim() : name.trim().replace(/\.md$/i, '') + '.md',
  )
  const key = $derived(file?.key ?? scope + '/' + filename)
  const valid = $derived(
    !!file ||
      (skill
        ? /^[a-z0-9-]{1,64}$/.test(filename)
        : filename.length > 3 && !/[\\/:*?"<>|]/.test(filename)),
  )
  let original = $state<string | null>(null)
  let content = $state(initial)
  let loading = $state(untrack(() => !!file?.exists))
  let failed = $state(false)
  let saving = $state(false)
  let discardDialog = $state<HTMLDialogElement>()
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
      (original !== null || (!!content.trim() && content !== initial)),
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

  export async function canLeave() {
    if (saving || asking) return false
    if (!dirty) return true
    const discard = await new Promise<boolean>((resolve) => (asking = resolve))
    if (!discard) (field && (!name || !valid) ? field : editor)?.focus({ preventScroll: true })
    return discard
  }
  function answer(discard: boolean) {
    discardDialog?.close()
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
      error = fileError(e)
      editor?.focus({ preventScroll: true })
    } finally {
      saving = false
    }
  }
  const createLabel = $derived(skill ? t('新建技能', 'New skill') : t('新建记忆', 'New note'))
  const heading = $derived(file?.name ?? createLabel)
  const nameHint = $derived(
    skill
      ? t('名称仅限小写字母、数字和短横线。', 'Use lowercase letters, digits and hyphens.')
      : t(
          '保存为项目记忆目录下的 Markdown 文件。',
          'Saved as Markdown in this project’s memory directory.',
        ),
  )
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
      <ArrowLeft size={15} />{section}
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
        placeholder={skill ? t('技能名称', 'Skill name') : t('文件名.md', 'File name.md')}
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
        {nameHint}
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
          placeholder={t('输入 Markdown 内容…', 'Write in Markdown…')}></textarea>
      {/if}
    </div>
  {/if}
</div>

{#if asking}
  <dialog
    class="modal"
    aria-labelledby="discard-title"
    aria-describedby="discard-file"
    bind:this={discardDialog}
    transition:surface|global={'dialog'}
    onintrostart={() => discardDialog?.showModal()}
    onkeydown={(e) => {
      if (e.key === 'Escape') e.stopPropagation()
    }}
    oncancel={(e) => {
      e.preventDefault()
      answer(false)
    }}
    onpointerdown={(e) => {
      if (e.target === discardDialog) answer(false)
    }}
  >
    <div class="pad">
      <h3 id="discard-title">{t('放弃未保存的修改？', 'Discard unsaved changes?')}</h3>
      <p id="discard-file" class="settings-note">{file?.name || filename || createLabel}</p>
      <div class="actions">
        <button class="secondary" onclick={() => answer(false)}>{t('继续编辑', 'Keep editing')}</button>
        <button class="primary danger" onclick={() => answer(true)}>
          {t('放弃修改', 'Discard changes')}
        </button>
      </div>
    </div>
  </dialog>
{/if}

<style>
  dialog {
    --modal-width: 380px;
    --modal-padding: 22px;
  }
  h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 570;
  }
  #discard-file {
    margin: 6px 0 22px;
    max-height: 30vh;
    overflow: auto;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 8px;
    font: var(--ui-font);
  }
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
