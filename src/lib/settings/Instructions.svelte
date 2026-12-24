<script lang="ts">
  import { Check } from 'lucide-svelte'
  import { onDestroy, untrack } from 'svelte'
  import { t, ui } from '../session.svelte'
  import RunIcon from '../RunIcon.svelte'
  import Modal from '../Modal.svelte'
  import { instructionChat, instructionPrompt } from './instructionChat'
  import { onboarding } from '../onboarding.svelte'

  let { path }: { path: string } = $props()
  const app = untrack(() => ui.app)
  const title = $derived(t('CCG 适配提示词', 'CCG instructions'))
  // The clipboard contains a bundled template and its destination only.
  // Never read or include the user's current instructions.
  const prompt = $derived(instructionPrompt(app.lang, path))
  let opened = $state(false)
  let copied = $state(false)
  let busy = $state<'' | 'copy' | 'open'>('')
  let error = $state('')
  let disposed = false
  onDestroy(() => {
    disposed = true
  })

  function show() {
    copied = false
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
        const chat = await instructionChat(app.lang, path)
        if (disposed || app !== ui.app || app.panel !== 'settings') return
        await app.enter(chat.cwd, chat)
        if (app === ui.app) throw Error('session_unavailable')
      }
      onboarding.acknowledgeInstructions()
      copied = true
      opened = false
    } catch {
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
      <div class="settings-label">
        {t('CCG 适配', 'CCG integration')}
        {#if onboarding.instructions}<span class="unread-dot" aria-hidden="true"></span>{/if}
      </div>
      <div class="settings-note">
        {t(
          '让 Claude Code 及时回应、汇报进度、说明关键决策并附上文件链接。',
          'Ask Claude Code to reply promptly, share progress, explain decisions and link to files.',
        )}
      </div>
    </div>
    <button class="settings-action" aria-label={title} aria-haspopup="dialog" onclick={show}>
      {#if copied}<Check size={15} />{t('已复制', 'Copied')}
      {:else}{t('配置指令', 'Set up')}{/if}
    </button>
  </div>
</div>

{#if opened}
  <Modal title={t('为所有项目添加 CCG 指令？', 'Add CCG rules for all projects?')} {cancel}>
    <p class="settings-note">
      {t(
        '选择“帮我处理”后，Claude Code 会在新会话中补充缺少的规则，保留原文。',
        '“Handle it for me” starts a new chat to add missing rules and keep your existing instructions.',
      )}
    </p>
    {#if error}<div class="settings-error" role="alert">{error}</div>{/if}
    <pre>{prompt}</pre>
    {#snippet actions()}
      {#if onboarding.instructions}
        <button
          class="cancel"
          disabled={!!busy}
          onclick={() => {
            onboarding.acknowledgeInstructions()
            cancel()
          }}
        >
          {t('不再提醒', 'Dismiss reminder')}
        </button>
      {:else}
        <button class="cancel" disabled={!!busy} onclick={cancel}>{t('取消', 'Cancel')}</button>
      {/if}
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
  pre {
    margin: 12px 0 0;
    background: var(--hover);
    border-radius: 10px;
    padding: 12px;
    font: 13px/1.6 var(--sans);
    white-space: pre-wrap;
    user-select: text;
    max-height: min(128px, 25vh);
    overflow-wrap: anywhere;
    overflow: auto;
  }
  pre:focus-visible {
    outline: 1px solid var(--muted);
    outline-offset: -1px;
  }
  .cancel {
    padding: 8px;
    margin-inline-start: -8px;
    margin-inline-end: auto;
    border-radius: 10px;
    color: var(--muted);
  }
  .cancel:hover {
    background: var(--hover);
  }
</style>
