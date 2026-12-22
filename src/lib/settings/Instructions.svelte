<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { Check, ChevronRight, Copy } from 'lucide-svelte'
  import { onDestroy, untrack } from 'svelte'
  import { t, ui } from '../session.svelte'
  import RunIcon from '../RunIcon.svelte'
  import Modal from '../Modal.svelte'
  import zh from './instructions.zh.md?raw'
  import en from './instructions.en.md?raw'

  let { path }: { path: string } = $props()
  const app = untrack(() => ui.app)
  const title = $derived(t('CCG 适配提示词', 'CCG instructions'))
  // The clipboard contains a bundled template and its destination only.
  // Never read or include the user's current instructions.
  const prompt = $derived(
    t(zh, en)
      .trim()
      .replace('{{file}}', () => path),
  )
  let opened = $state(false)
  let copied = $state(false)
  let preview = $state(false)
  let busy = $state<'' | 'copy' | 'open'>('')
  let error = $state('')
  let disposed = false
  onDestroy(() => {
    disposed = true
  })

  function show() {
    copied = preview = false
    error = ''
    opened = true
  }
  function cancel() {
    if (!busy) opened = false
  }
  async function apply(action: 'copy' | 'open') {
    if (busy || !opened) return
    busy = action
    error = ''
    const text = prompt
    let written = false
    try {
      await navigator.clipboard.writeText(text)
      written = true
      if (action === 'open') {
        const cwd = await invoke<string>('prepare_instruction_directory', { path })
        if (disposed || app !== ui.app || app.panel !== 'settings') return
        await app.enter(cwd, { prompt: text })
        if (app === ui.app) throw Error('session_unavailable')
      }
      copied = true
      opened = false
    } catch {
      if (!written) preview = true
      error = written
        ? t(
            '已复制。无法打开会话，请检查配置目录后重试。',
            'Copied. Check the configuration folder and try opening the chat again.',
          )
        : t(
            '无法访问剪贴板。请重试或手动复制下方提示词。',
            'Clipboard unavailable. Retry or copy the prompt below manually.',
          )
    } finally {
      busy = ''
    }
  }
</script>

<div class="settings-list">
  <div class="settings-row">
    <div>
      <div class="settings-label">{t('CCG 适配', 'CCG integration')}</div>
      <div class="settings-note">
        {t(
          '让 Claude Code 在主对话汇报进度、说明关键决策，并附上可点击的文件链接。',
          'Ask Claude Code to share progress, explain key decisions and link to files in the main chat.',
        )}
      </div>
    </div>
    <button class="settings-action" aria-label={title} aria-haspopup="dialog" onclick={show}>
      {#if copied}<Check size={15} />{t('已复制', 'Copied')}
      {:else}<Copy size={15} />{t('获取提示词', 'Get prompt')}{/if}
    </button>
  </div>
</div>

{#if opened}
  <Modal {title} {cancel} wide>
    <p class="settings-note">
      {t(
        '选择「帮我处理」会复制提示词，在下方文件所在目录新建会话并自动发送，请 Claude Code 只补充缺少的规则，保留原有内容。',
        '“Handle it for me” copies and sends this prompt in a new chat in the folder below. It asks Claude Code to add only missing rules and preserve existing content.',
      )}
    </p>
    <div class="target">
      <span class="settings-label">
        {t('个人指令 · 所有项目', 'Personal instructions · All projects')}
      </span>
      <span class="settings-note">{path}</span>
    </div>
    {#if error}<div class="settings-error" role="alert">{error}</div>{/if}
    <details bind:open={preview}>
      <summary><ChevronRight size={14} />{t('预览提示词', 'Preview prompt')}</summary>
      <pre>{prompt}</pre>
    </details>
    {#snippet actions()}
      <button class="cancel" disabled={!!busy} onclick={cancel}>{t('取消', 'Cancel')}</button>
      <button class="secondary" disabled={!!busy} onclick={() => apply('copy')}>
        {#if busy === 'copy'}<RunIcon state="running" />{/if}{t('仅复制', 'Copy only')}
      </button>
      <button class="primary" disabled={!!busy} onclick={() => apply('open')}>
        {#if busy === 'open'}<RunIcon state="running" />{/if}{t('帮我处理', 'Handle it for me')}
      </button>
    {/snippet}
  </Modal>
{/if}

<style>
  p {
    margin: 0;
  }
  .target {
    display: grid;
    background: var(--hover);
    padding: 11px 13px;
    border-radius: 10px;
    margin-block: 16px 12px;
  }
  summary {
    display: flex;
    gap: 5px;
    align-items: center;
    cursor: pointer;
    color: var(--muted);
    font: var(--meta-font);
    user-select: none;
    width: fit-content;
  }
  summary:hover {
    color: var(--ink);
  }
  summary:focus-visible {
    outline: 1px solid var(--muted);
    outline-offset: -1px;
    border-radius: 5px;
  }
  summary :global(svg) {
    transition: transform 180ms var(--ease-out);
  }
  details[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  pre {
    margin: 10px 0 0;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 12px;
    font: 13px/1.65 var(--mono);
    white-space: pre-wrap;
    user-select: text;
    max-height: 32vh;
    overflow: auto;
  }
  .cancel {
    padding: 8px 10px;
    margin-inline-end: auto;
    border-radius: 10px;
    color: var(--muted);
  }
  .cancel:hover {
    background: var(--hover);
  }
</style>
