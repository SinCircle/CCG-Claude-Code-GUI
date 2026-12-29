<script lang="ts">
  import { onMount } from 'svelte'
  import type { Session } from './claude'
  import { ui, t } from './session.svelte'
  import { chatDetails, tagsFrom } from './chatLibrary'
  let { session, close }: { session: Session; close: () => void } = $props()
  let dialog: HTMLDialogElement, input: HTMLInputElement
  let title = $state(''),
    tags = $state(''),
    error = $state(false)
  onMount(() => {
    title = session.title
    tags = chatDetails.get(session.id)?.tags.join(', ') || ''
    dialog.showModal()
    requestAnimationFrame(() => input?.select())
  })
  function save(e: SubmitEvent) {
    e.preventDefault()
    try {
      ui.app.organize(session, title, tagsFrom(tags))
      close()
    } catch {
      error = true
    }
  }
</script>

<dialog class="chat-details" bind:this={dialog} oncancel={close} aria-labelledby="details-title">
  <form onsubmit={save}>
    <strong id="details-title">{t('重命名与标签', 'Rename and tag')}</strong>
    <label>
      {t('会话名称', 'Chat name')}<input
        bind:this={input}
        maxlength="140"
        bind:value={title}
        placeholder={t('留空恢复原标题', 'Leave blank for the original title')}
      />
    </label>
    <label>
      {t('标签', 'Tags')}<input
        maxlength="580"
        bind:value={tags}
        placeholder={t('用逗号分隔', 'Separate with commas')}
      />
    </label>
    {#if error}<span role="alert">
        {t('未能保存，请检查本机存储。', 'Unable to save. Check local storage.')}
      </span>{/if}
    <footer>
      <button type="button" onclick={close}>{t('取消', 'Cancel')}</button><button
        class="primary"
        type="submit"
      >
        {t('保存', 'Save')}
      </button>
    </footer>
  </form>
</dialog>

<style>
  dialog {
    margin: auto;
    width: min(380px, 94vw);
    padding: 20px;
    background: var(--panel);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 16px;
    box-shadow: var(--menu-shadow);
  }
  dialog::backdrop {
    background: #0003;
  }
  form,
  label {
    display: grid;
    min-width: 0;
    gap: 14px;
  }
  label {
    gap: 6px;
    color: var(--muted);
    font-size: 13px;
  }
  input {
    color: var(--ink);
    width: 100%;
    padding: 8px 10px;
    background: var(--bg);
    border-radius: 9px;
    border: 1px solid var(--line);
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  button {
    padding: 6px 14px;
    border-radius: 9px;
  }
  button:hover {
    background: var(--hover);
  }
  button.primary {
    background: var(--ink);
    color: var(--panel);
  }
  span {
    color: var(--red);
  }
</style>
