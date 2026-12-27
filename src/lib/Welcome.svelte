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
  import { moveLogo, pageTurn } from './motion'

  let { configuring = $bindable(false) }: { configuring?: boolean } = $props()
  type Step = 'checking' | 'update' | 'install' | 'connection' | 'instructions' | 'error'
  let step = $state<Step>('checking')
  let logo: HTMLImageElement
  let checking = $state(false)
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
    void tick().then(() => advance(onboarding.entry === 'connection' ? checkClaude : check))
  })

  async function turn(next: Step) {
    if (step === next || !logo) return
    const node = logo
    const top = node.getBoundingClientRect().top
    // Preserve the outgoing scroll viewport when it leaves the grid.
    const page = node.parentElement?.querySelector<HTMLElement>('.page:not([inert])')
    if (page) page.style.height = getComputedStyle(page).height
    step = next
    await tick()
    moveLogo(node, top)
  }

  // Keep the current page visible while resolving the next step. A short
  // configuration probe after installation is not a trip back to Welcome.
  async function advance(resolve: () => Promise<Step>) {
    if (checking) return
    checking = true
    let next: Step
    try {
      next = await resolve()
    } finally {
      checking = false
    }
    await turn(next)
  }
  async function check(force = false): Promise<Step> {
    // A slow release endpoint should not block a working local installation.
    // The shared check continues and can still light the Settings indicator.
    const update = appUpdate.check(force ? 'force' : onboarding.entry === 'about' ? 'cached' : 'daily')
    const pending = force
      ? update
      : Promise.race([update, new Promise((resolve) => setTimeout(resolve, 4000))])
    await Promise.all([pending, kernel.refresh()])
    return appUpdate.release?.available || appUpdate.error ? 'update' : detect()
  }
  async function checkClaude() {
    await kernel.refresh()
    return detect()
  }
  async function detect(): Promise<Step> {
    if (kernel.missing) return 'install'
    if (!kernel.info) return 'error'
    try {
      return (await invoke<boolean>('claude_configured')) ? 'instructions' : 'connection'
    } catch {
      return 'error'
    }
  }
  async function install() {
    await kernel.update(true)
    return detect()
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

<section class="welcome" aria-label={t('首次启动引导', 'First-run setup')}>
  <div class="stack">
    <img bind:this={logo} alt="" src={mark} />
    {#key step}
      <div class="page" in:pageTurn={'right'} out:pageTurn={'left'}>
        <div class="setup">
          <h1 aria-live="polite">{heading}</h1>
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
            <div class="actions">
              {#if appUpdate.busy || checking}
                <UpdateMeter
                  progress={appUpdate.progress}
                  fallback={checking ? 'checking' : appUpdate.committing ? 'restarting' : 'downloading'}
                />
              {:else}
                <button class="soft" onclick={() => advance(detect)}>{t('稍后再说', 'Not now')}</button>
                {#if appUpdate.installed}
                  <button class="primary" onclick={() => appUpdate.updateNow()}>
                    <RotateCw size={16} />{t('重新启动', 'Restart CCG')}
                  </button>
                {:else if appUpdate.release?.available}
                  <button class="primary" onclick={() => appUpdate.download()}>
                    <Download size={16} />{t('更新并重启', 'Update and restart')}
                  </button>
                {:else}
                  <button
                    class="primary"
                    disabled={!!appUpdate.limitedUntil}
                    onclick={() => advance(() => check(true))}
                  >
                    <RotateCw size={16} />{t('重试', 'Retry')}
                  </button>
                {/if}
              {/if}
            </div>
          {:else if step === 'connection'}
            <ProviderForm bind:this={provider} bind:configuring complete={() => turn('instructions')} />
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
            {#if !checking && kernel.message && kernel.retry}
              <p role="alert">{t(kernel.message[0], kernel.message[1])}</p>
            {/if}
            <div class="actions">
              {#if checking}
                <UpdateMeter progress={kernel.progress} fallback="checking" />
              {:else}
                <button class="soft" onclick={() => onboarding.finish('connection')}>
                  {t('稍后设置', 'Set up later')}
                </button>
                {#if step === 'install'}
                  <button class="primary" onclick={() => advance(install)}>
                    <Download size={16} />{t('安装 Claude Code', 'Install Claude Code')}
                  </button>
                {:else}
                  <button class="primary" onclick={() => advance(checkClaude)}>
                    <RotateCw size={16} />{t('重新检测', 'Check again')}
                  </button>
                {/if}
              {/if}
            </div>
          {:else}
            <p>
              {t(
                '在新会话中请 Claude 更新个人 CLAUDE.md 的汇报、文件链接和媒体预览规则，保留你的自定义指令。',
                'Ask Claude in a new chat to update the rules for progress reports, file links and media previews in your personal CLAUDE.md while keeping your custom instructions.',
              )}
            </p>
            {#if failed}<p role="alert">
                {t(
                  '无法打开个人指令目录，请重试。',
                  'Couldn’t open the instructions folder. Try again.',
                )}
              </p>{/if}
            <div class="actions">
              <button
                class="soft"
                disabled={preparing}
                onclick={() => onboarding.finish('instructions')}
              >
                {t('跳过', 'Skip')}
              </button>
              <button class="primary" disabled={preparing} onclick={optimize}>
                {t('开始优化', 'Optimize now')}<ArrowRight size={16} />
              </button>
            </div>
          {/if}
        </div>
      </div>
    {/key}
  </div>
</section>

<style>
  .welcome {
    position: absolute;
    inset: 48px 0 0;
    z-index: 20;
    background: var(--bg);
    display: flex;
    overflow: clip;
    /* Balance the title bar above the content with equal space below. */
    padding: 16px 0 64px;
  }
  .stack {
    position: relative;
    margin: auto;
    display: grid;
    grid-template: auto minmax(0, 1fr) / minmax(0, 1fr);
    justify-items: center;
    gap: 14px;
    width: min(100%, 492px);
    max-height: 100%;
  }
  .page {
    grid-area: 2 / 1;
    width: 100%;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable both-edges;
    padding: 4px 20px;
  }
  /* The second row's midpoint is fixed even when its height changes.
     Center the outgoing page on it at its own height. */
  .page:global([inert]) {
    position: absolute;
    align-self: center;
  }
  .setup {
    width: min(100%, 408px);
    max-height: 100%;
    margin-inline: auto;
    display: flex;
    align-items: center;
    flex-direction: column;
    text-align: center;
    gap: 16px;
  }
  img {
    width: 48px;
    height: 48px;
    user-select: none;
    -webkit-user-drag: none;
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
    width: 100%;
    min-height: 40px;
    align-items: center;
    margin-top: 12px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    justify-content: center;
  }
  .actions button {
    min-height: 40px;
    padding: 0 20px;
    border-radius: 12px;
  }
</style>
