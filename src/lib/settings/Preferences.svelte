<script lang="ts">
  import { onMount, tick, type Snippet } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { Check, RotateCcw, X } from 'lucide-svelte'
  import { t, ui } from '../session.svelte'
  import Segmented from '../Segmented.svelte'
  import Choice from './Choice.svelte'
  import PageActions from './PageActions.svelte'
  import Switch from './Switch.svelte'
  import { chatOptions, custom, outputStyles, type Preferences, type Option } from './claudeOptions'
  import { fileError } from './files'

  let { heading }: { heading: Snippet<[Snippet?]> } = $props()
  let prefs = $state.raw<Preferences>()
  let loading = $state(false)
  let pending = $state('')
  let failure = $state('')
  let failedKey = $state('')
  let edit = $state('')
  let draft = $state('')
  let field = $state<HTMLInputElement>()
  let origin: HTMLElement | null
  const reset = $derived(t('恢复默认', 'Reset to default'))
  const refresh = $derived(t('重新读取设置', 'Reload settings'))
  const groups = $derived(chatOptions())
  const busy = $derived(!!pending || loading || !!edit)

  function choices(option: Option, current: Preferences[keyof Preferences]) {
    if (option.key === 'outputStyle')
      return outputStyles(ui.app.caps?.available_output_styles, prefs?.outputStyle)
    const entries = new Map(option.choices?.map(([id, name]) => [id, name] as const))
    if (typeof current === 'string' && !entries.has(current)) entries.set(current, current)
    if (option.placeholder) entries.set(custom, t('自定义…', 'Custom…'))
    return [['', option.fallback ?? t('默认', 'Default')], ...entries]
  }

  export function saving() {
    return !!pending
  }
  async function load() {
    if (loading || pending) return
    loading = true
    failure = failedKey = edit = ''
    try {
      prefs = await invoke<Preferences>('claude_options')
    } catch (e) {
      failure = fileError(e)
    } finally {
      loading = false
    }
  }
  onMount(() => void load())

  async function save(key: keyof Preferences, value: string | boolean | null) {
    if (!prefs || pending || loading) return
    const expected = prefs[key] ?? null
    if (value === expected) return cancel()
    pending = key
    failure = failedKey = ''
    try {
      prefs = await invoke<Preferences>('set_claude_option', { key, value, expected })
      if (edit) cancel()
    } catch (e) {
      failedKey = key
      failure =
        e === 'conflict'
          ? t(
              '此选项已在别处更改，请刷新后重试。',
              'This setting changed elsewhere. Refresh and try again.',
            )
          : fileError(e)
    } finally {
      pending = ''
    }
  }
  function cancel() {
    edit = ''
    void tick().then(() =>
      origin?.querySelector<HTMLButtonElement>('[role=combobox]')?.focus({ preventScroll: true }),
    )
  }
  async function choose(option: Option, value: string) {
    if (value === custom) {
      origin = document.activeElement?.closest('.settings-row') ?? null
      draft = String(prefs?.[option.key] ?? '')
      edit = option.key
      await tick()
      field?.focus()
      field?.select()
      return
    }
    const next = option.key === 'enableWorkflows' ? value === 'true' : value
    await save(option.key, value === '' ? null : next)
  }
</script>

{#snippet actions()}
  <PageActions label={refresh} {loading} disabled={!!pending} refresh={load} />
{/snippet}
{@render heading(actions)}
<div class="settings-note settings-intro">
  {t(
    '适用于所有项目，项目单独设置的选项优先。',
    'Personal defaults for all projects. Project settings take priority.',
  )}
</div>

{#if failure && !failedKey}
  <div class="settings-error" role="alert">{failure}</div>
{:else if !prefs}
  <div class="settings-empty">{t('正在读取设置…', 'Loading settings…')}</div>
{:else}
  {#each groups as group}
    <h2>{group.title}</h2>
    <div class="settings-list">
      {#each group.items as option (option.key)}
        {@const { key, label, note } = option}
        {@const current = prefs[key]}
        <div class="settings-row" data-option={key}>
          <div class="copy">
            <div class="settings-label">{label}</div>
            {#if note}<div class="settings-note">{note}</div>{/if}
            {#if key === 'powerShellTool' && current === null}
              <div class="settings-error" role="alert">
                {t(
                  '请检查 settings.json 中的 PowerShell 环境变量。',
                  'Check the PowerShell environment variable in settings.json.',
                )}
              </div>
            {:else if failure && failedKey === key}
              <div class="settings-error" role="alert">{failure}</div>
            {/if}
          </div>
          {#if edit === key}
            <form
              onsubmit={(event) => {
                event.preventDefault()
                if (draft.trim()) void save(key, draft.trim())
              }}
            >
              <input
                aria-label={label}
                spellcheck="false"
                bind:value={draft}
                bind:this={field}
                maxlength="256"
                disabled={!!pending}
                placeholder={option.placeholder}
                onkeydown={(e) => {
                  if (e.key === 'Escape' && !e.isComposing) {
                    e.preventDefault()
                    e.stopPropagation()
                    cancel()
                  }
                }}
              />
              <button
                type="button"
                class="icon"
                aria-label={t('取消', 'Cancel')}
                disabled={!!pending}
                onclick={cancel}
              >
                <X size={15} />
              </button>
              <button
                class="icon apply"
                aria-label={t('保存', 'Save')}
                disabled={!!pending || !draft.trim()}
              >
                <Check size={15} />
              </button>
            </form>
          {:else}
            <div class="controls">
              {#if key === 'autoCompactEnabled'}
                {#if current !== undefined}
                  <button
                    class="icon reset-option"
                    title={reset}
                    aria-label={reset + ' · ' + label}
                    disabled={busy}
                    onclick={() => save(key, null)}
                  >
                    <RotateCcw size={14} />
                  </button>
                {/if}
                <Switch
                  {label}
                  checked={prefs.autoCompactEnabled ?? true}
                  busy={pending === key}
                  disabled={busy && pending !== key}
                  onchange={(next) => save(key, next)}
                />
              {:else if key === 'powerShellTool'}
                {#if current !== null}
                  <Segmented
                    {label}
                    value={current === undefined ? 'auto' : current ? 'on' : 'off'}
                    options={[
                      {
                        value: 'auto',
                        label: t('默认', 'Auto'),
                        title: t('跟随 Claude Code', 'Use Claude Code defaults'),
                      },
                      { value: 'on', label: t('开启', 'On') },
                      { value: 'off', label: t('关闭', 'Off') },
                    ]}
                    disabled={busy}
                    onchange={(next) => save(key, next === 'auto' ? null : next === 'on')}
                  />
                {/if}
              {:else}
                <Choice
                  {label}
                  value={key === 'outputStyle' && String(current).toLowerCase() === 'default'
                    ? ''
                    : String(current ?? '')}
                  options={choices(option, current)}
                  disabled={busy}
                  choose={(value) => choose(option, value)}
                />
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/each}
{/if}

<style>
  .controls,
  form {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 4px;
    justify-content: flex-end;
    flex: 0 0 auto;
    max-width: 55%;
  }
  .controls :global(.choice) {
    flex: 0 1 auto;
  }
  .controls:has(:global(.choice)) {
    margin-right: -8px;
  }
  .reset-option {
    opacity: 0;
    transition:
      opacity 140ms var(--ease-out),
      background-color 140ms var(--ease-out);
  }
  .settings-row:is(:hover, :focus-within) .reset-option {
    opacity: 1;
  }
  .copy {
    flex: 1;
  }
  .copy .settings-error {
    margin: 4px 0 0;
  }
  form {
    flex-basis: 45%;
  }
  input {
    min-width: 0;
    flex: 1;
    font: var(--ui-font);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 6px 9px;
  }
  input:focus {
    border-color: color-mix(in srgb, var(--ink) 34%, var(--line));
  }
  button.apply {
    background: var(--ink);
    color: var(--panel);
  }
  @media (hover: none) {
    .reset-option {
      opacity: 1;
    }
  }
  @container settings (max-width:440px) {
    .settings-row:has(form) {
      flex-direction: column;
      align-items: stretch;
    }
    form {
      max-width: none;
    }
    .reset-option {
      width: 22px;
    }
  }
  @container settings (max-width:360px) {
    div.settings-row[data-option='powerShellTool'] {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 4px 10px;
    }
    .settings-row[data-option='powerShellTool'] .copy {
      display: contents;
    }
    .settings-row[data-option='powerShellTool'] .copy > :not(.settings-label) {
      grid-column: 1 / -1;
      margin: 0;
    }
    .settings-row[data-option='powerShellTool'] .controls {
      grid-area: 1 / 2;
      max-width: none;
    }
  }
</style>
