<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { Check, ChevronDown, FileText, Settings2 } from 'lucide-svelte'
  import { basename } from './claude'
  import { ui, t } from './session.svelte'
  import { anchorMenu } from './anchorMenu'
  import { surface } from './motion'
  import RollingText from './fold/RollingText.svelte'
  import SearchBox from './settings/SearchBox.svelte'
  import { fileError, type ClaudeFile } from './settings/files'

  const app = untrack(() => ui.app)
  const label = $derived(t('附加系统提示词', 'System prompts'))
  const selected = $derived(app.promptKeys)
  const count = $derived(selected.length ? 'ex' + selected.length : '')
  const deferred = $derived(app.promptDeferred)
  const waiting = $derived(t('任务结束后生效', 'Applies when idle'))
  const id = $props.id()
  let trigger: HTMLButtonElement
  let list = $state<HTMLElement>()!
  let expanded = $state(false)
  let files = $state.raw<ClaudeFile[]>()
  let error = $state('')
  let query = $state('')
  const matches = $derived(
    files?.filter((file) => file.name.toLowerCase().includes(query.trim().toLowerCase())),
  )

  function close() {
    expanded = false
  }
  function position(node: HTMLElement) {
    return anchorMenu(node, trigger, close, 'left')
  }
  async function open() {
    query = error = ''
    files = undefined
    expanded = true
    await tick()
    const menu = list
    try {
      const rows = await invoke<ClaudeFile[]>('list_claude_files', { cwd: '', kind: 'prompts' })
      if (menu !== list || !expanded) return
      files = rows
    } catch (e) {
      if (menu === list) error = fileError(e)
    }
    await tick()
    if (menu === list && expanded)
      list.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
  }
  function toggle(file: ClaudeFile) {
    app.setSystemPrompts(
      selected.includes(file.key) ? selected.filter((key) => key !== file.key) : [...selected, file.key],
    )
  }
  // One reconnect for all the changes made while the picker is open.
  $effect(() => {
    if (!expanded && !deferred && app.canReloadPrompts) untrack(() => void app.reloadPrompts())
  })
  function keys(e: KeyboardEvent) {
    if (e.isComposing || e.defaultPrevented || e.keyCode === 229) return
    if (e.key === 'Escape' && expanded) {
      e.preventDefault()
      close()
      trigger.focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!expanded) return void open()
      const rows = Array.from(list.querySelectorAll<HTMLElement>('input, .option'))
      const i = rows.indexOf(document.activeElement as HTMLElement)
      rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus()
    }
  }
</script>

<button
  class="prompt-trigger"
  bind:this={trigger}
  aria-label={label}
  title={[deferred ? waiting : label, ...selected.map(basename)].join(' · ')}
  aria-haspopup="dialog"
  aria-expanded={expanded}
  aria-controls={expanded ? id : undefined}
  onclick={() => (expanded ? close() : open())}
  onkeydown={keys}
>
  <RollingText lang={app.lang} id={selected.length} label={count} />
  <ChevronDown size={14} />
</button>

{#if expanded}
  <div
    class="picker"
    role="dialog"
    tabindex="-1"
    aria-label={label}
    {id}
    bind:this={list}
    use:position
    transition:surface={'context'}
    onkeydown={keys}
  >
    <div class="heading">
      <span>{deferred ? waiting : label}</span>
      {#if selected.length}
        <button onclick={() => app.setSystemPrompts([])}>{t('清空', 'Clear all')}</button>
      {/if}
    </div>
    {#if files && files.length > 5}
      <SearchBox
        label={t('搜索提示词', 'Search prompts')}
        bind:value={query}
        submit={() => {
          if (matches?.length) toggle(matches[0])
        }}
      />
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
    {#if !files && !error}
      <p role="status">{t('正在读取…', 'Loading…')}</p>
    {:else if files}
      <div class="prompts">
        {#each matches ?? [] as file (file.key)}
          <button
            class="option"
            title={file.path}
            aria-pressed={selected.includes(file.key)}
            onclick={() => toggle(file)}
          >
            <FileText size={15} /><span class="ellipsis">{file.name}</span>
            {#if selected.includes(file.key)}<Check size={14} />{/if}
          </button>
        {:else}
          <p role="status">
            {files.length
              ? t('没有匹配的提示词', 'No matching prompts')
              : t('在设置中创建或导入提示词文件。', 'Create or import prompts in Settings.')}
          </p>
        {/each}
      </div>
    {/if}
    <div class="footer">
      <button
        class="option"
        onclick={() => {
          close()
          app.show('settings', 'prompts')
        }}
      >
        <Settings2 size={15} />{t('管理提示词', 'Manage prompts')}
      </button>
    </div>
  </div>
{/if}

<style>
  .prompt-trigger {
    --roll-height: 18px;
    --roll-empty-margin: 0;
    flex: none;
    height: 26px;
    min-width: 24px;
    padding: 0 5px;
    gap: 0;
    border-radius: 7px;
    font: var(--meta-font);
    font-variant-numeric: tabular-nums;
    text-indent: 2px;
  }
  .prompt-trigger:not(:hover, :focus-visible) {
    color: var(--subtle);
  }
  .prompt-trigger :global(svg) {
    opacity: 0;
    transition:
      opacity 130ms var(--ease-out),
      transform 150ms var(--ease-out);
  }
  :global(.chat-title:hover) .prompt-trigger :global(svg),
  .prompt-trigger:is(:focus-visible, [aria-expanded='true']) :global(svg) {
    opacity: 1;
  }
  .prompt-trigger[aria-expanded='true'] :global(svg) {
    transform: rotate(180deg);
  }
  .picker {
    position: fixed;
    inset: auto;
    z-index: 1000;
    margin: 0;
    padding: 5px;
    width: min(284px, calc(100vw - 14px));
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel);
    box-shadow: var(--menu-shadow);
    color: var(--ink);
    font: var(--ui-font);
    user-select: none;
  }
  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 9px;
    color: var(--muted);
    font: var(--meta-font);
  }
  .heading button {
    padding-inline: 4px;
  }
  .picker :global(.filter) {
    margin: 3px 5px 6px;
  }
  .prompts {
    max-height: min(340px, 45vh);
    overflow: auto;
  }
  .option {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    width: 100%;
    min-height: 32px;
    padding: 5px 9px;
    gap: 9px;
    border-radius: 7px;
    text-align: left;
  }
  .option:focus-visible {
    outline-offset: -2px;
  }
  .option span {
    flex: 1;
  }
  .option :global(svg),
  p {
    color: var(--muted);
  }
  .option[aria-pressed='true'] {
    font-weight: 500;
  }
  .footer {
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--line);
  }
  p {
    margin: 6px 9px 10px;
  }
  p[role='alert'] {
    color: var(--red);
  }
</style>
