<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { ArrowRight, Download, RotateCw } from 'lucide-svelte'
  import { appUpdate } from './appUpdate.svelte'
  import { kernel } from './kernel.svelte'
  import { onboarding } from './onboarding.svelte'
  import { ui, t } from './session.svelte'
  import { instructionChat } from './settings/instructionChat'
  import ProviderForm from './settings/ProviderForm.svelte'
  import UpdateMeter from './settings/UpdateMeter.svelte'
  import RunIcon from './RunIcon.svelte'
  import mark from './claude-logo.svg'

  let { configuring = $bindable(false) }: { configuring?: boolean } = $props()
  type Step = 'checking' | 'update' | 'install' | 'connection' | 'instructions' | 'error'
  let step = $state<Step>('checking')
  let preparing = $state(false)
  let provider = $state.raw<ReturnType<typeof ProviderForm>>()
  export function canLeave() {
    return (
      !preparing &&
      !provider?.saving() &&
      !kernel.updating &&
      !appUpdate.committing &&
      appUpdate.phase !== 'downloading'
    )
  }
  let failed = $state(false)
  const heading = $derived(
    {
      checking: t('欢迎使用 CCG', 'Welcome to CCG'),
      update: appUpdate.release?.available
        ? t('更新 CCG', 'Update CCG')
        : t('欢迎使用 CCG', 'Welcome to CCG'),
      install: t('安装 Claude Code', 'Install Claude Code'),
      connection: t('连接 Claude Code', 'Connect Claude Code'),
      instructions: t('让 Claude 更好地配合 CCG', 'Get more out of CCG'),
      error: t('未能检测 Claude Code', 'Couldn’t verify Claude Code'),
    }[step],
  )
  onMount(() => {
    void tick().then(() => (onboarding.entry === 'connection' ? checkClaude() : check()))
  })

  async function check(force = false) {
    step = 'checking'
    // A slow release endpoint should not block a working local installation.
    // The shared check continues and can still light the Settings indicator.
    const update = appUpdate.check(force ? 'force' : onboarding.entry === 'about' ? 'cached' : 'daily')
    const pending = force
      ? update
      : Promise.race([update, new Promise((resolve) => setTimeout(resolve, 4000))])
    await Promise.all([pending, kernel.refresh()])
    if (appUpdate.release?.available || appUpdate.error) step = 'update'
    else await detect()
  }
  async function checkClaude() {
    step = 'checking'
    await kernel.refresh()
    await detect()
  }
  async function detect() {
    if (kernel.missing) {
      step = 'install'
      return
    }
    if (!kernel.info) {
      step = 'error'
      return
    }
    step = 'checking'
    try {
      step = (await invoke<boolean>('claude_configured')) ? 'instructions' : 'connection'
    } catch {
      step = 'error'
    }
  }
  async function install() {
    await kernel.update(true)
    if (!kernel.missing) await detect()
  }
  async function optimize() {
    preparing = true
    try {
      onboarding.finish('done', await instructionChat(ui.app.lang))
    } catch {
      failed = true
      preparing = false
    }
  }
</script>

<section class="welcome" aria-labelledby="welcome-title">
  <div class="setup" class:compact={step === 'connection'}>
    <img alt="" src={mark} />
    <h1 id="welcome-title" aria-live="polite">{heading}</h1>
    {#if step === 'checking'}
      <p class="checking">
        <RunIcon state="running" label={t('检测中', 'Checking')} />{t(
          '正在检查本机环境和更新…',
          'Checking your setup and updates…',
        )}
      </p>
    {:else if step === 'update'}
      {#if appUpdate.error}
        <p role="alert">{t(appUpdate.error[0], appUpdate.error[1])}</p>
      {:else if appUpdate.release}
        <p>{t('发现新版本', 'New version available')} · CCG v{appUpdate.release?.latest}</p>
      {/if}
      {#if appUpdate.busy}
        <UpdateMeter
          progress={appUpdate.progress}
          fallback={appUpdate.committing ? 'restarting' : 'downloading'}
        />
      {:else}
        <div class="actions">
          <button class="soft" onclick={detect}>{t('稍后再说', 'Not now')}</button>
          {#if appUpdate.installed}
            <button class="primary" onclick={() => appUpdate.restart()}>
              <RotateCw size={16} />{t('重新启动', 'Restart CCG')}
            </button>
          {:else if appUpdate.release?.available}
            <button class="primary" onclick={() => appUpdate.download()}>
              <Download size={16} />{t('更新并重启', 'Update and restart')}
            </button>
          {:else}
            <button class="primary" disabled={!!appUpdate.limitedUntil} onclick={() => check(true)}>
              <RotateCw size={16} />{t('重试', 'Retry')}
            </button>
          {/if}
        </div>
      {/if}
    {:else if step === 'connection'}
      <ProviderForm bind:this={provider} bind:configuring complete={() => (step = 'instructions')} />
    {:else if step === 'install' || step === 'error'}
      <p>
        {step === 'install'
          ? t(
              'CCG 通过 Claude Code 运行会话。将从 Anthropic 下载并安装到当前用户目录。',
              'CCG uses Claude Code to run chats. It will be downloaded from Anthropic and installed for your account.',
            )
          : t(
              '请检查本机安装和登录状态。已有配置会保留。',
              'Check your installation and sign-in. Your existing settings will be preserved.',
            )}
      </p>
      {#if kernel.updating}
        <UpdateMeter progress={kernel.progress} fallback="installing" />
      {:else}
        {#if kernel.message && kernel.retry}<p role="alert">
            {t(kernel.message[0], kernel.message[1])}
          </p>{/if}
        <div class="actions">
          <button class="soft" onclick={() => onboarding.finish('connection')}>
            {t('稍后设置', 'Set up later')}
          </button>
          {#if step === 'install'}
            <button class="primary" onclick={install}>
              <Download size={16} />{t('安装 Claude Code', 'Install Claude Code')}
            </button>
          {:else}
            <button class="primary" onclick={checkClaude}>
              <RotateCw size={16} />{t('重新检测', 'Check again')}
            </button>
          {/if}
        </div>
      {/if}
    {:else}
      <p>
        {t(
          '在新会话中请 Claude 优化个人 CLAUDE.md，让文件链接、图片预览和进度汇报更好用。保留你已有的指令。',
          'Ask Claude in a new chat to improve file links, image previews and progress updates in your personal CLAUDE.md. Your existing instructions stay in place.',
        )}
      </p>
      {#if failed}<p role="alert">
          {t('无法打开个人指令目录，请重试。', 'Couldn’t open the instructions folder. Try again.')}
        </p>{/if}
      <div class="actions">
        <button class="soft" disabled={preparing} onclick={() => onboarding.finish('instructions')}>
          {t('跳过', 'Skip')}
        </button>
        <button class="primary" disabled={preparing} onclick={optimize}>
          {t('开始优化', 'Optimize now')}<ArrowRight size={16} />
        </button>
      </div>
    {/if}
  </div>
</section>

<style>
  .welcome {
    position: absolute;
    inset: 48px 0 0;
    z-index: 20;
    background: var(--bg);
    display: flex;
    overflow-y: auto;
    padding: 22px 24px max(38px, 10vh);
  }
  .setup {
    width: min(100%, 408px);
    margin: auto;
    display: flex;
    align-items: center;
    flex-direction: column;
    text-align: center;
    gap: 16px;
  }
  img {
    width: 46px;
    height: 46px;
  }
  h1 {
    margin: 2px 0 0;
    font-size: 25px;
    line-height: 1.3;
    letter-spacing: -0.025em;
    font-weight: var(--heading-weight);
  }
  p {
    margin: 0;
    color: var(--muted);
    line-height: 1.75;
    text-wrap: pretty;
  }
  .checking {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  [role='alert'] {
    color: var(--red);
  }
  .actions {
    margin-top: 12px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    justify-content: center;
  }
  .actions button {
    padding: 10px 20px;
    border-radius: 12px;
  }
  .compact {
    gap: 10px;
  }
  .compact img {
    width: 35px;
    height: 35px;
  }
  .compact h1 {
    font-size: 22px;
  }
</style>
