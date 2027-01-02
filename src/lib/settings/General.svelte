<script module lang="ts">
  import { invoke } from '@tauri-apps/api/core'

  // Explorer integration is opt-in. Share the saved preference and any pending
  // write across page changes without launching PowerShell to open Settings.
  const menuKey = 'cf:explorerMenu'
  let menuEnabled = $state(localStorage.getItem(menuKey) === '1')
  let menuTarget = $state<boolean>()
  const menuBusy = $derived(menuTarget !== undefined)
  let menuFailed = $state(false)

  async function setExplorerMenu(enabled: boolean, chinese: boolean) {
    if (menuBusy) return
    menuTarget = enabled
    menuFailed = false
    try {
      const result = await invoke<boolean>('set_explorer_menu', { enabled, chinese })
      if (result !== enabled) throw new Error('Explorer menu change was not applied')
      menuEnabled = enabled
      localStorage.setItem(menuKey, enabled ? '1' : '0')
    } catch {
      menuFailed = true
    } finally {
      menuTarget = undefined
    }
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import { open } from '@tauri-apps/plugin-dialog'
  import {
    Monitor,
    Sun,
    Moon,
    AlertTriangle,
    Download,
    Check,
    RotateCw,
    RotateCcw,
    FolderOpen,
  } from 'lucide-svelte'
  import { version } from '../../../package.json'
  import Segmented from '../Segmented.svelte'
  import Switch from './Switch.svelte'
  import Choice from './Choice.svelte'
  import UpdateMeter from './UpdateMeter.svelte'
  import { kernel } from '../kernel.svelte'
  import { appUpdate } from '../appUpdate.svelte'
  import { dailyUpdates } from '../dailyUpdates.svelte'
  import { onboarding } from '../onboarding.svelte'
  import SetupRow from './SetupRow.svelte'
  import {
    approvalTimeout,
    autoTitle,
    chatWidth,
    messageSize,
    notifyOtherChats,
    notificationPreview,
    notificationSound,
    timeMarkers,
  } from '../appPreferences.svelte'
  import { disclose } from '../motion'
  import { desktop, ui, t } from '../session.svelte'

  onMount(() => {
    void ui.app.manageCli('open')
    if (desktop) void appUpdate.check('cached')
  })

  const app = $derived(ui.app)
  const resetFolder = $derived(t('重置默认项目文件夹', 'Reset default project folder'))
  let choosingFolder = $state(false)
  let folderError = $state(false)
  async function changeFolder(reset = false) {
    if (choosingFolder) return
    choosingFolder = true
    folderError = false
    try {
      const folder = reset
        ? ''
        : await open({
            directory: true,
            defaultPath: app.defaultProject || undefined,
            title: t('选择默认项目文件夹', 'Choose default project folder'),
          })
      if (folder !== null) app.defaultProject = folder
    } catch {
      folderError = true
    } finally {
      choosingFolder = false
    }
  }
  const checkCcg = $derived(t('检查 CCG 更新', 'Check for CCG updates'))
  const cliBusy = $derived(kernel.reading || kernel.checking || kernel.updating)
  const autoLabel = $derived(t('自动更新 CCG', 'Automatically update CCG'))
  const timeoutLabel = $derived(t('无操作自动拒绝', 'Auto-deny unanswered requests'))
  const appearance = $derived([
    {
      label: t('对话宽度', 'Chat width'),
      setting: chatWidth,
      choices: [t('较窄', 'Narrow'), t('默认', 'Default'), t('较宽', 'Wide')],
    },
    {
      label: t('正文字号', 'Message text size'),
      setting: messageSize,
      choices: [t('较小', 'Small'), t('默认', 'Default'), t('较大', 'Large')],
    },
  ])
  const updateHint = $derived(
    kernel.message && (kernel.retry || kernel.result === 'updated')
      ? t(kernel.message[0], kernel.message[1])
      : kernel.missing
        ? t(
            '从 Anthropic 下载并为当前用户安装 Claude Code。',
            'Download Claude Code from Anthropic and install it for this user.',
          )
        : kernel.release?.available
          ? t('更新到 ', 'Update to ') + kernel.release.latest
          : '',
  )
  const checkHint = $derived(
    kernel.missing
      ? t('重新检测 Claude Code', 'Detect Claude Code again')
      : kernel.checkFailed
        ? t('检查失败，单击重试', 'Check failed. Click to retry.')
        : t('检查 Claude Code 更新', 'Check for Claude Code updates'),
  )
  let lastMenuClick = -Infinity
  function changeExplorerMenu() {
    const now = performance.now()
    if (menuBusy || now - lastMenuClick < 250) return
    lastMenuClick = now
    void setExplorerMenu(!menuEnabled, app.lang === 'zh')
  }
</script>

{#snippet currentStatus(label: string)}
  <span class="status-icon" aria-hidden="true"><Check size={15} /><RotateCw size={15} /></span>
  {label}
{/snippet}

{#snippet product(name: 'CCG' | 'Claude Code', value: string, available: boolean, path?: string)}
  <span>{name}</span>
  <span class="product-version {name === 'CCG' ? 'ccg-version' : 'kernel-version'}" title={path}>
    <span class="ellipsis">{value}</span>
    {#if available}<span class="unread-dot" aria-hidden="true"></span>{/if}
  </span>
{/snippet}

{#snippet toggle(label: string, checked: boolean, onchange: (enabled: boolean) => void, note?: string)}
  <div>
    <div class="settings-label">{label}</div>
    {#if note}<div class="settings-note">{note}</div>{/if}
  </div>
  <Switch {label} {checked} {onchange} />
{/snippet}

{#if onboarding.connection}
  <div class="settings-list">
    <SetupRow resume />
  </div>
{/if}
<h2>{t('界面', 'Interface')}</h2>
<div class="settings-list">
  <div class="settings-row">
    <span class="settings-label">{t('界面语言', 'Language')}</span>
    <Segmented
      label={t('界面语言', 'Language')}
      value={app.lang}
      options={[
        { value: 'zh', label: '简体中文' },
        { value: 'en', label: 'English' },
      ] as const}
      onchange={(next) => app.setLang(next)}
    />
  </div>
  <div class="settings-row">
    <span class="settings-label">{t('外观', 'Theme')}</span>
    <Segmented
      label={t('外观', 'Theme')}
      value={app.theme}
      options={[
        { value: 'system', label: t('系统', 'System'), icon: Monitor },
        { value: 'light', label: t('浅色', 'Light'), icon: Sun },
        { value: 'dark', label: t('深色', 'Dark'), icon: Moon },
      ]}
      onchange={(next) => app.setTheme(next)}
    />
  </div>
  {#each appearance as { label, setting, choices }}
    <div class="settings-row">
      <span class="settings-label">{label}</span>
      <Segmented
        {label}
        value={setting.value}
        options={setting.options.map((value, i) => ({ value, label: choices[i], title: value + ' px' }))}
        onchange={(next) => (setting.value = next)}
      />
    </div>
  {/each}
  <div class="settings-row">
    <span class="settings-label">{t('时间分隔', 'Time markers')}</span>
    <Segmented
      label={t('时间分隔', 'Time markers')}
      value={timeMarkers.value}
      options={[
        { value: 'off', label: t('隐藏', 'Off') },
        {
          value: 'auto',
          label: t('自动', 'Auto'),
          title: t('在开头和间隔 30 分钟后显示', 'At the start and after 30 minutes of inactivity'),
        },
        { value: 'turn', label: t('每轮', 'Each turn') },
      ] as const}
      onchange={(value) => (timeMarkers.value = value)}
    />
  </div>
  <div class="settings-row">
    <div>
      <div class="settings-label">{timeoutLabel}</div>
      <div class="settings-note">
        {t(
          '到时拒绝权限和计划请求，跳过提问。在弹窗内操作即可取消本次倒计时。',
          'Deny permissions and plans or skip questions after this time. Interacting with the prompt cancels its timer.',
        )}
      </div>
    </div>
    <Choice
      label={timeoutLabel}
      value={String(approvalTimeout.value)}
      options={approvalTimeout.options.map((seconds) => [
        String(seconds),
        seconds ? seconds + t(' 秒', 's') : t('关闭', 'Off'),
      ])}
      choose={(value) => (approvalTimeout.value = Number(value))}
    />
  </div>
</div>
<h2>{t('新会话', 'New chats')}</h2>
<div class="settings-list">
  <div class="settings-row default-project">
    <div>
      <div class="settings-label">{t('默认项目文件夹', 'Default project folder')}</div>
      <div class="settings-note ellipsis" title={app.defaultProject}>
        {app.defaultProject || '~/.ccg/default-workspace'}
      </div>
      {#if folderError}
        <div class="settings-note" role="alert">
          {t('无法设置默认文件夹。', 'Could not set the default folder.')}
        </div>
      {/if}
    </div>
    <div class="menu-controls">
      {#if app.customProject}
        <button
          class="icon"
          title={resetFolder}
          aria-label={resetFolder}
          disabled={choosingFolder}
          onclick={() => changeFolder(true)}
        >
          <RotateCcw size={15} />
        </button>
      {/if}
      <button class="settings-action" disabled={choosingFolder} onclick={() => changeFolder()}>
        <FolderOpen size={15} />
        {t('更改', 'Change')}
      </button>
    </div>
  </div>
  <div class="settings-row explorer-menu">
    <div>
      <div class="settings-label">{t('资源管理器右键菜单', 'Explorer context menu')}</div>
      <div class="settings-note">
        {t('右击文件夹或目录空白处，用 CCG 打开项目。', 'Open a folder in CCG from File Explorer.')}
      </div>
    </div>
    <div class="menu-controls" aria-busy={menuBusy}>
      <div role="status" id="explorer-status">
        {#if menuFailed}{t('切换失败', 'Update failed')}{/if}
      </div>
      <Switch
        label={t('资源管理器右键菜单', 'Explorer context menu')}
        checked={menuTarget ?? menuEnabled}
        busy={menuBusy}
        onchange={changeExplorerMenu}
      />
    </div>
  </div>
  <div class="settings-row">
    {@render toggle(
      t('自动生成会话标题', 'Generate chat titles'),
      autoTitle.value,
      (on) => (autoTitle.value = on),
      t('关闭后，CCG 直接使用首条消息作为标题。', 'When off, CCG uses the first message as the title.'),
    )}
  </div>
</div>
<h2>{t('通知', 'Notifications')}</h2>
<div class="settings-list">
  <div class="settings-row notifications">
    {@render toggle(
      t('系统通知', 'System notifications'),
      app.notifications,
      (on) => app.setNotifications(on),
      t('会话完成或需要你处理时通知。', 'When a chat finishes or needs your attention.'),
    )}
  </div>
  {#if app.notifications}
    <div class="notification-options" transition:disclose>
      <div class="settings-row">
        {@render toggle(
          t('前台接收其他会话通知', 'Other chats while CCG is in focus'),
          notifyOtherChats.value,
          (on) => app.setNotifyOtherChats(on),
          t(
            '关闭后，使用 CCG 时只显示其他会话的未读标记。',
            'When off, only unread indicators appear while you use CCG.',
          ),
        )}
      </div>
      <div class="settings-row">
        {@render toggle(
          t('通知声音', 'Notification sound'),
          notificationSound.value,
          (on) => (notificationSound.value = on),
        )}
      </div>
      <div class="settings-row">
        {@render toggle(
          t('显示通知预览', 'Show notification previews'),
          notificationPreview.value,
          (on) => app.setNotificationPreview(on),
          t(
            '关闭后只显示状态，隐藏会话名和内容。',
            'When off, notifications hide chat titles and content.',
          ),
        )}
      </div>
    </div>
  {/if}
</div>
<h2>{t('版本与更新', 'Version and updates')}</h2>
<div class="settings-list">
  <div class="settings-row ccg">
    <div class="ccg-copy">
      <div class="settings-label ccg-name">
        {@render product('CCG', 'v' + version, dailyUpdates.ccg)}
      </div>
      {#if appUpdate.finishing}
        <div class="settings-note" id="ccg-detail" role="status">
          {t(
            '正在等待无法恢复的操作结束，随后更新并继续会话。',
            'Waiting for work that cannot be resumed. CCG will then update and continue your chats.',
          )}
        </div>
      {:else if appUpdate.waiting}
        <div class="settings-note" id="ccg-detail" role="status">
          {t(
            `v${appUpdate.target} 已下载，连续空闲 5 分钟后自动更新并重启。`,
            `v${appUpdate.target} downloaded. CCG will update and restart after 5 idle minutes.`,
          )}
        </div>
      {:else if appUpdate.error}
        <div class="settings-note" id="ccg-detail" role="alert">{t(...appUpdate.error)}</div>
      {/if}
    </div>
    <button
      class="settings-action ccg-update"
      class:current={!!appUpdate.installed || appUpdate.release?.available === false}
      disabled={appUpdate.busy || !!appUpdate.limitedUntil}
      aria-busy={appUpdate.busy}
      aria-describedby={appUpdate.finishing || appUpdate.waiting || appUpdate.error
        ? 'ccg-detail'
        : undefined}
      title={!appUpdate.busy && !appUpdate.installed && appUpdate.release?.available === false
        ? checkCcg
        : undefined}
      aria-label={!appUpdate.release && !appUpdate.installed && !appUpdate.busy ? checkCcg : undefined}
      onclick={() => {
        if (appUpdate.finishing) appUpdate.cancel()
        else if (appUpdate.waiting || appUpdate.installed) void appUpdate.updateNow()
        else if (appUpdate.release?.available) void appUpdate.download()
        else void appUpdate.check()
      }}
    >
      <span class="ccg-status" aria-live="polite" aria-atomic="true">
        {#if appUpdate.busy}
          <UpdateMeter
            progress={appUpdate.progress}
            fallback={appUpdate.phase === 'restarting'
              ? 'restarting'
              : appUpdate.committing
                ? 'installing'
                : 'checking'}
          />
        {:else if appUpdate.finishing}
          {t('取消', 'Cancel')}
        {:else if appUpdate.waiting}
          {t('现在更新', 'Update now')}
        {:else if appUpdate.installed}
          <RotateCw size={15} />{t('重新启动', 'Restart CCG')}
        {:else if appUpdate.release?.available}
          <span class="ellipsis">{t('更新至 ', 'Update to ')}{appUpdate.release.latest}</span>
        {:else if appUpdate.release}
          {@render currentStatus(t('已是最新', 'Up to date'))}
        {:else}
          <RotateCw size={14} />{t('检查更新', 'Check')}
        {/if}
      </span>
    </button>
  </div>
  <div class="settings-row ccg-auto">
    <div>
      <div class="settings-label">{autoLabel}</div>
      <div class="settings-note">
        {t(
          '每 12 小时检查稳定版。等任务结束、草稿和编辑处理完，连续空闲 5 分钟后静默更新。',
          'Check every 12 hours. Update silently after tasks finish, changes are saved and CCG is idle for 5 minutes.',
        )}
      </div>
      {#if appUpdate.unsaved}
        <div class="settings-note" role="alert">
          {t(
            '偏好无法保存，仅本次生效。',
            'Could not save this preference. It applies only to this session.',
          )}
        </div>
      {/if}
    </div>
    <Switch
      label={autoLabel}
      checked={appUpdate.automatic}
      disabled={appUpdate.phase === 'downloading' || appUpdate.committing}
      onchange={(enabled) => appUpdate.setAutomatic(enabled)}
    />
  </div>
  <div class="settings-row kernel">
    <div class="settings-label kernel-name">
      {@render product(
        'Claude Code',
        kernel.info?.version.replace(/\s*\(Claude Code\)$/i, '') ||
          (kernel.missing ? t('未检测到', 'Not found') : kernel.reading ? '…' : ''),
        dailyUpdates.cli,
        kernel.info?.path,
      )}
    </div>
    {#if kernel.missing || kernel.checkFailed}
      <button
        class="icon kernel-check"
        disabled={cliBusy}
        aria-label={checkHint}
        title={checkHint}
        onclick={() => void app.manageCli('check')}
      >
        {#if kernel.checkFailed}<AlertTriangle size={15} />{:else}<RotateCw size={15} />{/if}
      </button>
    {/if}
    <button
      class="settings-action kernel-update"
      class:current={kernel.current}
      disabled={cliBusy}
      aria-busy={cliBusy}
      title={!cliBusy && kernel.current && !updateHint ? checkHint : undefined}
      aria-describedby={updateHint ? 'kernel-detail' : undefined}
      onclick={() =>
        void app.manageCli(kernel.current ? 'check' : kernel.missing ? 'install' : 'update')}
    >
      <span class="kernel-status" aria-live="polite" aria-atomic="true">
        {#if cliBusy}
          <UpdateMeter
            progress={kernel.progress}
            fallback={kernel.installing ? 'installing' : kernel.updating ? 'updating' : 'checking'}
          />
        {:else if kernel.missing}
          {#if kernel.retry}
            <RotateCw size={14} />{t('重试安装', 'Retry install')}
          {:else}
            <Download size={14} />{t('一键安装', 'Install CLI')}
          {/if}
        {:else if kernel.retry}
          <RotateCw size={14} />{t('重试', 'Retry')}
        {:else if kernel.current}
          {@render currentStatus(
            kernel.result === 'installed'
              ? t('已安装', 'Installed')
              : kernel.result === 'updated'
                ? t('已更新', 'Updated')
                : t('已是最新', 'Up to date'),
          )}
        {:else if kernel.result === 'unchanged'}
          <Check size={15} />{t('未变更', 'No change')}
        {:else if kernel.release?.available}
          <span class="ellipsis">{t('更新至 ', 'Update ')}{kernel.release.latest}</span>
        {:else}
          <Download size={14} />{t('更新内核', 'Update CLI')}
        {/if}
      </span>
    </button>
    {#if updateHint}<span id="kernel-detail" role="tooltip">{updateHint}</span>{/if}
  </div>
</div>

<style>
  .notification-options .settings-row:first-child {
    box-shadow: inset 0 1px var(--line);
  }
  #explorer-status:empty {
    display: none;
  }
  .menu-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
  }
  #explorer-status {
    display: flex;
    font-size: 13px;
    color: var(--red);
    white-space: nowrap;
  }
  .kernel {
    position: relative;
  }
  .ccg-copy,
  .kernel-name {
    flex: 1;
    min-width: 0;
  }
  #ccg-detail {
    text-wrap: pretty;
  }
  #ccg-detail[role='alert'] {
    color: var(--red);
  }
  .ccg-name,
  .kernel-name {
    display: flex;
    align-items: baseline;
    gap: 0 6px;
    white-space: nowrap;
  }
  .product-version {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
    min-height: 21px;
    line-height: 21px;
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    user-select: text;
    font-weight: 400;
  }
  button.settings-action.ccg-update,
  button.settings-action.kernel-update {
    flex: 0 0 106px;
    height: 32px;
    padding: 4px 8px;
    font-size: 13px;
  }
  button.settings-action.ccg-update.current,
  button.settings-action.kernel-update.current {
    background: transparent;
    color: var(--muted);
    opacity: 1;
  }
  .status-icon {
    display: grid;
  }
  .status-icon :global(svg) {
    grid-area: 1 / 1;
    transition: opacity 120ms;
  }
  .status-icon :global(svg:last-child),
  button:is(:hover, :focus-visible) .status-icon :global(svg:first-child) {
    opacity: 0;
  }
  button:is(:hover, :focus-visible) .status-icon :global(svg:last-child) {
    opacity: 1;
  }
  button.settings-action[aria-busy='true'] {
    opacity: 1;
    cursor: progress;
  }
  .ccg-status,
  .kernel-status {
    display: flex;
    width: 100%;
    height: 20px;
    line-height: 20px;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  #kernel-detail {
    position: absolute;
    z-index: 1;
    right: 0;
    bottom: 100%;
    max-width: min(100%, 300px);
    padding: 7px 11px;
    border-radius: 10px;
    background: var(--ink);
    color: var(--bg);
    font: 12px/1.5 var(--sans);
    pointer-events: none;
    visibility: hidden;
    opacity: 0;
  }
  .kernel-update:is(:hover, :focus-visible) + #kernel-detail {
    visibility: visible;
    opacity: 1;
    transition-delay: 0.25s;
  }
  div.settings-row.kernel {
    gap: 6px;
  }

  @container settings (max-width: 430px) {
    div.settings-row:has(:global(.seg)),
    div.default-project {
      align-items: flex-start;
      flex-direction: column;
      gap: 8px;
    }
    .default-project > div {
      max-width: 100%;
    }
    .kernel-name {
      flex-direction: column;
      align-items: flex-start;
    }
    .kernel-name .product-version {
      flex: none;
      max-width: 100%;
    }
  }
  @container settings (max-width:325px) {
    .ccg-name,
    .kernel-name {
      font-size: 13px;
    }
    button.settings-action.ccg-update,
    button.settings-action.kernel-update {
      flex-basis: 99px;
    }
  }
</style>
