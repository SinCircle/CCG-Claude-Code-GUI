<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { Check, Eye, EyeOff, Plus, RotateCw } from 'lucide-svelte'
  import { t } from '../session.svelte'
  import { onboarding } from '../onboarding.svelte'
  import { disclose } from '../motion'
  import RunIcon from '../RunIcon.svelte'

  let { configuring = $bindable(false), complete }: { configuring?: boolean; complete: () => void } =
    $props()
  let baseUrl = $state('')
  let showModels = $state(false)
  let apiKey = $state('')
  let reveal = $state(false)
  let options = $state.raw<string[]>([])
  let selected = $state.raw<string[]>([])
  let query = $state('')
  let busy = $state<'' | 'fetch' | 'save'>('')
  export function saving() {
    return busy === 'save'
  }
  let error = $state('')
  const credentials = $derived({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim() })
  const ready = $derived(showModels && !!credentials.baseUrl && !!credentials.apiKey && !busy)
  const id = $derived(query.trim())
  const matches = $derived(options.filter((m) => m.toLowerCase().includes(id.toLowerCase())))
  const manual = $derived(id && !options.includes(id))
  const models = $derived(selected.length || !id || options.length ? selected : [id])
  const canSave = $derived(
    ready && models.length > 0 && !['invalid_url', 'invalid_key', 'unauthorized'].includes(error),
  )
  const message = $derived.by(() => {
    switch (error) {
      case '':
        return ''
      case 'invalid_url':
        return t('请使用 HTTPS 地址。本机服务也可以用 HTTP。', 'Use HTTPS, or HTTP for a local server.')
      case 'invalid_key':
      case 'unauthorized':
        return t('请检查 API Key 和服务地址。', 'Check your API key and base URL.')
      case 'network':
      case 'no_models':
        return t('无法获取模型，可手动输入模型 ID。', 'Couldn’t load models. Enter a model ID manually.')
      case 'invalid_models':
        return t('请检查模型 ID，不能包含空格。', 'Check the model IDs. Spaces are not allowed.')
      case 'conflict':
      case 'auth_failed':
        return t('本机配置可能已更改，请重新检测。', 'Local settings may have changed. Check again.')
      default:
        return t(
          '无法保存，请检查 Claude Code 配置文件。',
          'Couldn’t save. Check your Claude Code settings file.',
        )
    }
  })
  $effect(() => {
    configuring = !!(apiKey || baseUrl || busy)
    return () => {
      configuring = false
    }
  })
  function reset() {
    options = []
    selected = []
    query = ''
    error = ''
  }
  function revealModels() {
    showModels = !!baseUrl.trim()
  }
  function toggle(model: string) {
    if (error === 'invalid_models' || error === 'no_models' || error === 'network') error = ''
    selected = selected.includes(model) ? selected.filter((m) => m !== model) : [...selected, model]
  }
  function add() {
    if (!id || busy) return
    if (manual) options = [id, ...options]
    if (!selected.includes(id)) toggle(id)
    query = ''
  }
  async function fetchModels() {
    if (!ready) return
    busy = 'fetch'
    error = ''
    try {
      const list = await invoke<string[]>('provider_models', credentials)
      options = [...new Set([...selected, ...list])]
      query = ''
    } catch (e) {
      error = String(e)
    } finally {
      busy = ''
    }
  }
  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!canSave) return
    busy = 'save'
    try {
      if (error === 'conflict' || error === 'auth_failed') {
        if (await invoke<boolean>('claude_configured')) complete()
        error = ''
        return
      }
      await invoke('configure_claude', { ...credentials, models })
      complete()
    } catch (e) {
      error = String(e)
    } finally {
      busy = ''
    }
  }
</script>

<form onsubmit={save} autocomplete="off">
  <p class="intro">
    {t('使用兼容 Anthropic Messages 的服务。', 'Use a provider that supports Anthropic Messages.')}
  </p>
  <label for="base-url">Base URL</label>
  <div class="field">
    <input
      id="base-url"
      placeholder="https://api.anthropic.com"
      spellcheck="false"
      bind:value={baseUrl}
      oninput={(event) => {
        if (!event.currentTarget.value.trim()) showModels = false
        reset()
      }}
      onpointerleave={revealModels}
      onblur={revealModels}
      disabled={!!busy}
      maxlength={2048}
    />
  </div>
  <label for="api-key">API Key</label>
  <div class="field">
    <input
      id="api-key"
      type={reveal ? 'text' : 'password'}
      autocomplete="new-password"
      spellcheck="false"
      placeholder={t('输入 API Key', 'Enter your API key')}
      bind:value={apiKey}
      oninput={reset}
      disabled={!!busy}
      maxlength={8192}
    />
    <button
      type="button"
      class="icon"
      aria-label={reveal ? t('隐藏密钥', 'Hide key') : t('显示密钥', 'Show key')}
      onclick={() => (reveal = !reveal)}
    >
      {#if reveal}<EyeOff size={16} />{:else}<Eye size={16} />{/if}
    </button>
  </div>
  {#if showModels}
    <div class="model-input" transition:disclose>
      <div class="head">
        <label for="model-id">{t('模型', 'Models')}</label>
        <button type="button" class="fetch" disabled={!ready} onclick={fetchModels}>
          {#if busy === 'fetch'}<RunIcon
              state="running"
              label={t('获取中', 'Fetching')}
            />{:else}<RotateCw size={13} />{/if}
          {t('获取模型', 'Fetch models')}
        </button>
      </div>
      <div class="field">
        <input
          id="model-id"
          spellcheck="false"
          placeholder={options.length
            ? t('搜索或添加模型 ID', 'Find or add a model ID')
            : t('输入模型 ID 或从服务获取', 'Enter a model ID or fetch models')}
          bind:value={query}
          disabled={!!busy}
          maxlength={512}
          onkeydown={(e) => {
            if (e.key === 'Enter' && !e.isComposing) {
              e.preventDefault()
              add()
            }
          }}
        />
        {#if manual}<button
            class="icon"
            type="button"
            disabled={!!busy}
            aria-label={t('添加模型', 'Add model')}
            onclick={add}
          >
            <Plus size={16} />
          </button>{/if}
      </div>
    </div>
  {/if}
  {#if showModels && matches.length}
    <div class="models" transition:disclose>
      {#each matches as model (model)}
        <label>
          <input
            type="checkbox"
            disabled={!!busy}
            checked={selected.includes(model)}
            onchange={() => toggle(model)}
          />
          <span class="box"><Check size={13} /></span>
          <span class="ellipsis" title={model}>{model}</span>
          {#if selected[0] === model}<small>{t('默认', 'Default')}</small>{/if}
        </label>
      {/each}
    </div>
  {/if}
  {#if message}<p role="alert">{message}</p>{/if}
  <div class="actions">
    <button class="soft" type="button" disabled={!!busy} onclick={() => onboarding.finish('connection')}>
      {t('稍后设置', 'Set up later')}
    </button>
    <button class="primary" type="submit" disabled={!canSave}>
      {#if busy === 'save'}<RunIcon state="running" label={t('保存中', 'Saving')} />{/if}
      {error === 'conflict' || error === 'auth_failed'
        ? t('重新检测', 'Check again')
        : t('保存并继续', 'Save and continue')}
    </button>
  </div>
</form>

<style>
  form {
    width: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    text-align: left;
  }
  .intro {
    text-align: center;
    margin: 0;
    color: var(--muted);
  }
  .head,
  form > label {
    display: flex;
    margin: 12px 2px 5px;
    align-items: center;
    justify-content: space-between;
    font-weight: 500;
    font-size: 13px;
  }
  .field,
  .models {
    background: var(--panel);
    border-radius: 11px;
    border: 1px solid var(--line);
  }
  .field {
    display: flex;
    align-items: center;
    padding: 0 5px 0 12px;
    transition: border-color 0.15s;
  }
  .field:focus-within {
    border-color: var(--accent);
  }
  .field input {
    flex: 1;
    min-width: 0;
    height: 40px;
  }
  small {
    color: var(--subtle);
    font-size: 12px;
  }
  .fetch {
    font-weight: 400;
    font-size: 13px;
    padding: 3px 7px;
    margin: -3px -6px -3px 0;
  }
  .models {
    /* Let the results give up space before the form's actions scroll away. */
    min-height: 44px;
    max-height: 168px;
    overflow-y: auto;
    margin-top: 7px;
    padding: 4px;
  }
  .models label {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    padding: 7px 9px;
    border-radius: 7px;
    font-size: 13px;
  }
  .models label:hover {
    background: var(--hover);
  }
  .models input {
    position: absolute;
    margin: 0;
    width: 16px;
    height: 16px;
    opacity: 0;
    cursor: pointer;
  }
  .box {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    flex: none;
    border: 1px solid color-mix(in srgb, var(--subtle) 60%, transparent);
    border-radius: 5px;
    color: transparent;
  }
  .models input:checked + .box {
    background: var(--ink);
    color: var(--bg);
    border-color: var(--ink);
  }
  .models input:focus-visible + .box {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .models small {
    margin-left: auto;
    flex: none;
  }
  [role='alert'] {
    margin: 8px 0 0;
    color: var(--red);
    font-size: 13px;
  }
  .actions {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-top: 18px;
  }
  .actions button {
    padding: 10px 16px;
    border-radius: 12px;
  }
</style>
