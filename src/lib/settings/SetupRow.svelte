<script lang="ts">
  import { tick } from 'svelte'
  import { RotateCcw } from 'lucide-svelte'
  import { onboarding } from '../onboarding.svelte'
  import { appUpdate } from '../appUpdate.svelte'
  import { kernel } from '../kernel.svelte'
  import { t, ui } from '../session.svelte'

  let { resume = false }: { resume?: boolean } = $props()
  async function open(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    const button = event.currentTarget
    const chat = await onboarding.start(resume ? 'connection' : 'about')
    if (chat) await ui.app.enter(chat.cwd, chat)
    else {
      await tick()
      button.focus({ preventScroll: true })
    }
  }
</script>

<div class="settings-row">
  <span class="settings-label">
    {#if resume}
      Claude Code <span class="unread-dot" aria-hidden="true"></span>
    {:else}
      {t('首次启动引导', 'First-run setup')}
    {/if}
  </span>
  <button
    class="settings-action"
    class:rerun-setup={!resume}
    disabled={kernel.updating || appUpdate.busy || appUpdate.waiting}
    onclick={open}
  >
    {#if resume}
      {t('继续设置', 'Resume setup')}
    {:else}
      <RotateCcw size={15} />{t('重新运行', 'Run again')}
    {/if}
  </button>
</div>
