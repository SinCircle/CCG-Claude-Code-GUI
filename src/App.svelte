<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte'
  import { approvalTimers } from './lib/approvalTimers'
  import { approvalTimeout } from './lib/appPreferences.svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { listen } from '@tauri-apps/api/event'
  import { traySessions } from './lib/sessionStatus'
  import { trackReferenceSelection } from './lib/ReferenceIcon.svelte'
  import { fileDrops, referenceDrags } from './lib/fileDrop'
  import { appUpdate } from './lib/appUpdate.svelte'
  import { flushDrafts } from './lib/drafts'
  import { dailyUpdates } from './lib/dailyUpdates.svelte'
  import { onboarding } from './lib/onboarding.svelte'
  import Welcome from './lib/Welcome.svelte'
  import { surface } from './lib/motion'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import {
    PanelLeft,
    SquarePen,
    ArrowLeft,
    Minus,
    Square,
    X,
    ChevronLeft,
    Terminal as TerminalIcon,
    Copy,
    PanelRight,
  } from 'lucide-svelte'
  import { ui, t, desktop, historyIsDrawer } from './lib/session.svelte'
  import { sidebarSize } from './lib/Sidebar.svelte'
  import { kernel } from './lib/kernel.svelte'
  const app = $derived(ui.app)
  $effect(() => approvalTimers.sync(ui.tabs, approvalTimeout.value))
  onDestroy(() => approvalTimers.sync([], 0))
  $effect(() => {
    for (const tab of ui.tabs) tab.persistInput()
  })
  const firstRun = desktop && onboarding.firstRun ? onboarding.start() : undefined
  let configuring = $state(false)
  let welcome = $state.raw<ReturnType<typeof Welcome>>()
  import { basename, normalize } from './lib/claude'
  import History from './lib/History.svelte'
  import Recent from './lib/Recent.svelte'
  import Dialog from './lib/Dialog.svelte'
  import PromptPicker from './lib/PromptPicker.svelte'
  import Modal from './lib/Modal.svelte'
  import Toast from './lib/Toast.svelte'
  import Settings from './lib/settings/Settings.svelte'
  import { appearance, loadAppearance } from './lib/settings/personalization.svelte'
  let settingsPage = $state.raw<ReturnType<typeof Settings>>()
  const settings = $derived(app.panel === 'settings')
  const updatePrompt = $derived(appUpdate.phase === 'prompt')
  let changes = $state.raw<{
    since: string
    view: typeof import('./lib/settings/WhatsNew.svelte').default
  }>()
  let readingChanges = $state(false)
  $effect(() => {
    // A tray-only update stays silent. Once open, keep the reader in place
    // through focus changes until the user dismisses it.
    if (!changes || readingChanges || !ui.foreground || app.booting || onboarding.active) return
    if (updatePrompt || appUpdate.committing || app.panel || app.view === 'native') return
    readingChanges = true
  })
  function closeChanges() {
    changes = undefined
    readingChanges = false
  }
  const canExitSetup = $derived(
    onboarding.active && onboarding.entry !== 'startup' && !updatePrompt && !!welcome?.canLeave(),
  )
  const restartBlocked = $derived(
    readingChanges || configuring || ui.blocksRestart || !!settingsPage?.blocksRestart(),
  )
  $effect(() => {
    if (appUpdate.finishing && !ui.mustFinishForUpdate) untrack(() => void appUpdate.finishPending())
  })
  $effect(() => {
    if (!appUpdate.waiting) return
    // Track only changes between occupied and idle, not task progress ticks.
    const blocked = restartBlocked
    const reset = () => appUpdate.activity()
    untrack(reset)
    if (blocked) return
    const events = ['pointerdown', 'keydown', 'wheel', 'input', 'focus']
    for (const event of events) window.addEventListener(event, reset, { capture: true, passive: true })
    return () => {
      for (const event of events) window.removeEventListener(event, reset, true)
    }
  })
  import Chat from './lib/Chat.svelte'
  import SidePanel from './lib/SidePanel.svelte'
  import ContextMenu from './lib/ContextMenu.svelte'
  import ImageViewer from './lib/ImageViewer.svelte'
  import MediaControls from './lib/MediaControls.svelte'
  import MediaViewer from './lib/MediaViewer.svelte'
  import { player } from './lib/media.svelte'
  let imageViewer = $state.raw<ReturnType<typeof ImageViewer>>()
  import { resumeLaunches } from './lib/session.svelte'
  $effect(() => {
    if (!app.panel && !onboarding.active) resumeLaunches()
  })
  const osTheme = matchMedia('(prefers-color-scheme:dark)')
  let dark = $state(osTheme.matches)
  let max = $state(false)
  const win = desktop ? getCurrentWindow() : null
  let width = $state(innerWidth)
  const history = $derived(app.view !== 'native' && app.historyOpen)
  const overlay = $derived(historyIsDrawer(width))
  const drawer = $derived(history && overlay)
  let sidebar = $state.raw<ReturnType<typeof History>>()
  const sidebarLayout = $derived(sidebarSize(width, !!sidebar?.isWide()))
  let settingsOrigin: HTMLElement | null = null
  $effect.pre(() => {
    if (settings) {
      settingsOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null
    } else if (settingsOrigin) {
      const from = settingsOrigin
      settingsOrigin = null
      void tick().then(() => {
        if (app.panel) return
        if (from.isConnected && !from.closest('[inert]')) from.focus({ preventScroll: true })
        if (document.activeElement === document.body)
          document
            .querySelector<HTMLElement>(drawer ? '.settings-link' : '.composer textarea')
            ?.focus({ preventScroll: true })
      })
    }
  })
  let drawerOrigin: HTMLElement | null = null
  $effect.pre(() => {
    // Capture the editor (including side chat) before inert removes its focus.
    const from = document.activeElement
    drawerOrigin = drawer && from instanceof HTMLElement && from.closest('.workspace') ? from : null
  })
  $effect(() => {
    if (drawer && !app.booting && !app.panel && !document.activeElement?.closest('.history'))
      sidebar?.focusSearch()
  })
  const sideLabel = $derived(
    app.side
      ? t('收起侧栏', 'Close panel')
      : app.sideTabs.length
        ? t('展开侧栏', 'Open panel')
        : t('侧聊', 'Side chat'),
  )
  function openLink(event: MouseEvent) {
    if (!(event.target instanceof Element) || event.defaultPrevented || app.panel || onboarding.active)
      return
    const link = event.target.closest<HTMLElement>('.file-link[data-file-path]')?.dataset
    if (!link?.filePath || !imageViewer) return
    void app.openDocument(link.filePath, Number(link.fileLine) || undefined, {
      image: imageViewer.showFile,
      media: (cwd, path, current) => player.open(cwd, path, current),
    })
  }
  function toggleSide() {
    app.toggleSide()
    if (!app.side)
      void tick().then(() =>
        document
          .querySelector<HTMLTextAreaElement>('.composer textarea')
          ?.focus({ preventScroll: true }),
      )
  }
  async function closeHistory() {
    const origin = drawerOrigin
    app.setHistoryVisible(false)
    await tick()
    if (history || app.panel) return
    const target =
      origin?.isConnected && !origin.closest('[inert]')
        ? origin
        : document.querySelector<HTMLElement>(
            app.sideExpanded ? 'aside [role="tab"][aria-selected="true"]' : '.composer textarea',
          )
    target?.focus({ preventScroll: true })
    if (document.activeElement === document.body)
      document.querySelector<HTMLElement>('.history-button')?.focus({ preventScroll: true })
  }
  function toggleHistory() {
    if (history) closeHistory()
    else app.setHistoryVisible(true)
  }
  const project = $derived(app.view === 'history' ? app.scope : app.cwd)
  const folders = $derived.by(() => {
    // Include the current chat in Ctrl+Tab even if it was opened from history.
    const byPath = new Map(ui.folders.map((w) => [normalize(w.cwd), w]))
    if (app.view === 'chat' && app.cwd) byPath.set(normalize(app.cwd), app)
    return [...byPath.values()]
  })
  const summary = $derived(ui.status.label)
  const notice = $derived(ui.status.noticeLabel)
  const name = $derived(basename(project))
  const sessionTitle = $derived(app.title.trim())
  const caption = $derived(sessionTitle || name || (app.view === 'chat' ? t('新会话', 'New chat') : ''))
  const winTitle = $derived(notice && !ui.foreground ? ui.status.windowNotice : caption || 'CCG')
  function switchFolder(step: number) {
    const i = folders.indexOf(app)
    const next = folders[(i + step + folders.length) % folders.length]
    if (next) void app.switchTo(next)
  }
  $effect(() => {
    appearance.dark = app.theme === 'system' ? dark : app.theme === 'dark'
    document.documentElement.classList.toggle('dark', appearance.dark)
    document.documentElement.lang = app.lang === 'zh' ? 'zh-CN' : 'en'
  })
  $effect(() => {
    void win?.setTitle(winTitle)
  })
  $effect(() => {
    if (desktop)
      void invoke('tray_status', {
        title: summary ? 'CCG · ' + summary : 'CCG',
        unread: !!notice,
        menu: {
          zh: app.lang === 'zh',
          notifications: app.notifications,
          blocked:
            onboarding.active ||
            updatePrompt ||
            readingChanges ||
            appUpdate.committing ||
            !!app.panel ||
            app.view === 'native' ||
            app.rewindPending ||
            app.booting,
          sessions: traySessions(ui.tabs, app.lang),
        },
      }).catch((e) => console.warn('Tray status unavailable', e))
  })
  function searchChats() {
    if (!history) app.history(app.view === 'history' ? app.scope : '')
    void tick().then(() => sidebar?.focusSearch(true))
  }
  onMount(trackReferenceSelection)
  onMount(referenceDrags)
  onMount(loadAppearance)
  onMount(() => {
    const stopUpdates = desktop
      ? appUpdate.start({
          blocked: () => restartBlocked,
          mustFinish: () => ui.mustFinishForUpdate,
          flushDrafts,
          context: () => (firstRun && app.booting ? { pendingStartup: true } : ui.restartContext),
        })
      : undefined
    const drop = fileDrops()
    const drops = win?.onDragDropEvent(({ payload }) => {
      if (!onboarding.active) void drop(payload)
    })
    const menu = desktop
      ? listen<string>('tray-action', ({ payload }) => {
          if (payload === 'notifications') {
            app.setNotifications(!app.notifications)
            return
          }
          if (
            app.panel ||
            readingChanges ||
            onboarding.active ||
            app.view === 'native' ||
            app.rewindPending ||
            app.booting
          )
            return
          if (payload === 'new') void app.newChat()
          if (payload === 'search') searchChats()
          if (payload === 'settings') app.show('settings')
        })
      : undefined
    const update = () => (dark = osTheme.matches)
    osTheme.addEventListener('change', update)
    const refreshMaximized = async () => {
      max = await win!.isMaximized()
    }
    if (win) void refreshMaximized().catch(() => {})
    const unlisten = win?.onResized(refreshMaximized)
    let stopDaily: (() => void) | undefined
    let disposed = false
    if (desktop) {
      void appUpdate
        .changesSince()
        .then(async (since) => {
          if (!since) return
          const { default: view } = await import('./lib/settings/WhatsNew.svelte')
          if (!disposed) changes = { since, view }
        })
        .catch((e) => console.warn('Changelog unavailable', e))
    }
    app
      .boot(firstRun)
      .catch((e) => {
        app.fail(e)
        app.loading = false
        app.booting = false
      })
      .finally(() => {
        if (desktop && !disposed) stopDaily = dailyUpdates.start()
      })
    return () => {
      disposed = true
      stopDaily?.()
      stopUpdates?.()
      osTheme.removeEventListener('change', update)
      void unlisten?.then((f) => f())
      void drops?.then((f) => f())
      void menu?.then((f) => f())
    }
  })
  function shortcuts(e: KeyboardEvent) {
    if (onboarding.active) {
      if (canExitSetup && e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) {
        e.preventDefault()
        onboarding.finish()
      }
      if (e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')) e.preventDefault()
      return
    }
    if (updatePrompt || appUpdate.committing || e.isComposing || e.defaultPrevented || e.keyCode === 229)
      return
    if (e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')) {
      e.preventDefault()
      if (!app.panel && (history || app.view === 'history')) void app.refresh()
      return
    }
    if (e.key === 'Escape' && app.panel) {
      e.preventDefault()
      if (settings) return void settingsPage?.escape()
      if (app.rewindPending) return
      app.panel = ''
      return
    }
    if (app.panel || app.view === 'native' || e.defaultPrevented) return
    if (
      e.key === 'Escape' &&
      history &&
      (overlay || (e.target as Element)?.closest?.('.history, .history-button'))
    ) {
      e.preventDefault()
      closeHistory()
      return
    }
    if (!e.ctrlKey || e.altKey || e.metaKey) return
    const k = e.key.toLowerCase()
    if (k === 'tab' && folders.length > 1) {
      e.preventDefault()
      switchFolder(e.shiftKey ? -1 : 1)
      return
    }
    if (e.shiftKey) return
    if (
      k === 'f' &&
      app.view === 'chat' &&
      !app.sideExpanded &&
      !app.editing &&
      !document.querySelector('dialog[open]') &&
      !(e.target as Element)?.closest?.('.side-panel, .document-view')
    ) {
      e.preventDefault()
      if (drawer) void closeHistory()
      app.find ??= { term: '', index: 0 }
      void tick().then(() => {
        const input = document.querySelector<HTMLInputElement>('.find-chat input')
        input?.focus()
        input?.select()
      })
      return
    }
    if (k === 'b' && app.view === 'chat') {
      e.preventDefault()
      toggleSide()
    }
    if (k === 'n') {
      e.preventDefault()
      void app.newChat()
    }
    if (k === ',') {
      e.preventDefault()
      app.show('settings')
    }
    if (k === 'h') {
      e.preventDefault()
      toggleHistory()
    }
    if (k === 'k') {
      e.preventDefault()
      searchChats()
    }
  }
</script>

<svelte:window onclick={openLink} onkeydown={shortcuts} bind:innerWidth={width} />
<div
  class="layout"
  inert={appUpdate.committing}
  class:invisible={app.booting && !onboarding.active}
  class:withHistory={history}
  style:--sidebar-width={sidebarLayout.base + 'px'}
  style:--history-width={sidebarLayout.width + 'px'}
  class:overlay
  class:config={settings}
>
  <header data-tauri-drag-region>
    {#if onboarding.active}
      {#if onboarding.entry === 'startup'}
        <button class="language" onclick={() => app.setLang(app.lang === 'zh' ? 'en' : 'zh')}>
          {t('English', '简体中文')}
        </button>
      {:else}
        <button class="back exit-setup" disabled={!canExitSetup} onclick={() => onboarding.finish()}>
          <ArrowLeft size={16} />{t('返回设置', 'Back to settings')}
        </button>
      {/if}
    {:else if settings}
      <div class="settings-top" data-tauri-drag-region>
        <button class="back" onclick={() => settingsPage?.close()}>
          <ArrowLeft size={16} />{t('返回应用', 'Back to app')}
        </button>
      </div>
    {:else if app.view === 'native'}
      <button class="back" onclick={() => app.leaveNative()}>
        <ChevronLeft size={16} />{t('返回会话', 'Back to chat')}
      </button>
      <span class="dim ellipsis">{name} / Claude Code</span>
    {:else}
      <div class="left-actions" data-tauri-drag-region>
        <button
          class="icon history-button"
          aria-expanded={history}
          aria-keyshortcuts="Control+H"
          title={t('历史会话', 'History') + '  Ctrl+H'}
          onclick={toggleHistory}
        >
          <PanelLeft size={17} />
          {#if notice && !history}
            <span class="unread-dot" role="img" aria-label={notice}></span>
          {/if}
        </button>
        <button
          class="icon new-chat"
          title={t('新会话', 'New chat') + '  Ctrl+N'}
          onclick={() => app.newChat()}
        >
          <SquarePen size={17} />
        </button>
      </div>
      {#if caption}
        <div class="chat-title" data-tauri-drag-region>
          <div
            class="caption ellipsis"
            title={sessionTitle || project || caption}
            data-tauri-drag-region
          >
            {caption}
          </div>
          {#if app.view === 'chat'}
            {#key app}<PromptPicker />{/key}
          {/if}
        </div>
      {/if}
    {/if}
    <div class="drag" data-tauri-drag-region></div>
    {#if player.active && !onboarding.active}
      <MediaControls track={player.active} mode="header" />
    {/if}
    {#if !settings && !onboarding.active && app.view === 'chat'}
      <button
        class="icon side-button"
        aria-expanded={!!app.side}
        aria-keyshortcuts="Control+B"
        aria-label={sideLabel}
        title={sideLabel + '  Ctrl+B'}
        onclick={toggleSide}
      >
        <PanelRight size={17} />
      </button>
      <button
        class="icon"
        disabled={!app.canEnterNative}
        title={t('原生 Claude Code', 'Native Claude Code')}
        onclick={() => app.show('native')}
      >
        <TerminalIcon size={17} />
      </button>
    {/if}
    <div class="sys">
      <button aria-label={t('最小化', 'Minimize')} onclick={() => win?.minimize()}>
        <Minus size={15} />
      </button>
      <button aria-label={t('最大化', 'Maximize')} onclick={() => win?.toggleMaximize()}>
        {#if max}<Copy size={12} />{:else}<Square size={12} />{/if}
      </button>
      <button
        class="close"
        title={t('隐藏到托盘', 'Hide to tray')}
        aria-label={t('关闭', 'Close')}
        onclick={() => win?.close()}
      >
        <X size={16} />
      </button>
    </div>
  </header>
  {#if app.view === 'native'}
    {#await import('./lib/Native.svelte') then component}
      {@const Native = component.default}<Native />
    {:catch e}<p>{String(e)}</p>{/await}
  {:else}
    <main inert={settings || onboarding.active}>
      {#if history}
        {#if overlay}<button
            class="scrim"
            transition:surface={'scrim'}
            aria-label={t('收起历史', 'Close history')}
            onclick={closeHistory}
          ></button>{/if}
        <History bind:this={sidebar} />
      {/if}
      <div class="workspace" inert={drawer}>
        {#if app.view === 'history'}
          <div class="landing"><Recent /></div>
        {:else}
          {#key app.key}
            <Chat />
            <SidePanel />
          {/key}
        {/if}
      </div>
    </main>
  {/if}
  <!-- Key the whole lifetime. Reopening during exit must not resume the old
       component and clear the new page's close / unsaved-changes handler. -->
  {#key app.settingsRequest}
    {#if settings}<Settings bind:this={settingsPage} />{/if}
  {/key}
  {#if onboarding.active}
    <Welcome bind:this={welcome} bind:configuring />
  {/if}
</div>
{#if app.panel && !settings}{#key app.panel}<Dialog />{/key}{/if}
{#if changes && readingChanges}
  <changes.view since={changes.since} close={closeChanges} />
{/if}
{#if updatePrompt}
  <Modal
    wide
    title={t(`CCG v${appUpdate.target} 已下载`, `CCG v${appUpdate.target} downloaded`)}
    cancel={() => appUpdate.cancel()}
  >
    <p class="update-note">
      {t(
        '重启后，CCG 会从已保存的进度继续前台和后台会话。未保存的编辑可能丢失。',
        'CCG will resume running chats from saved progress after restarting. Unsaved edits may be lost.',
      )}
    </p>
    <p class="update-note">
      {ui.mustFinishForUpdate
        ? t(
            '有操作无法跨重启恢复，CCG 会等它们结束。待审批的请求仍需处理。',
            'CCG will wait for work that cannot be resumed. Pending approvals still need a response.',
          )
        : t(
            '闲时更新会等所有会话空闲，且连续 5 分钟没有操作后再重启。',
            'Update when idle waits for all chats to be idle and five minutes without interaction before restarting.',
          )}
    </p>
    {#snippet actions()}
      <button class="secondary" onclick={() => appUpdate.cancel()}>
        {t('取消', 'Cancel')}
      </button>
      <button class="primary" onclick={() => appUpdate.whenIdle()}>
        {t('闲时更新', 'Update when idle')}
      </button>
      <button class="secondary" onclick={() => void appUpdate.updateNow()}>
        {ui.mustFinishForUpdate ? t('结束后更新', 'Update after tasks') : t('现在更新', 'Update now')}
      </button>
    {/snippet}
  </Modal>
{/if}
{#if !onboarding.active}
  <ContextMenu />
  <ImageViewer bind:this={imageViewer} />
  <MediaViewer />
{/if}
{#if app.error && !app.panel && !onboarding.active}
  <Toast kind="error" message={app.error} close={() => (app.error = '')} />
{:else if app.setupHint && kernel.missing && !kernel.updating && !app.panel && !onboarding.active}
  <Toast
    kind="setup"
    message={t('未检测到 Claude Code', 'Claude Code not found')}
    close={() => (app.setupHint = false)}
  >
    <button class="setup-link" onclick={() => app.show('settings')}>
      {t('前往设置', 'Open settings')}
    </button>
  </Toast>
{/if}

<style>
  .language {
    margin-left: 12px;
    padding: 6px 10px;
    color: var(--muted);
    font: var(--ui-font);
  }
  .update-note {
    margin: 6px 0 0;
    font: var(--ui-font);
    line-height: 1.6;
    color: var(--muted);
  }
  /* Preserve ordinary scrolling on runtimes without WebView2's pinch setting. */
  :global(html) {
    touch-action: pan-x pan-y;
  }
  .history-button {
    position: relative;
  }
  .history-button .unread-dot {
    position: absolute;
    top: 4px;
    right: 4px;
    box-shadow: 0 0 0 2px var(--bg);
  }
  .invisible {
    visibility: hidden;
  }
  .layout {
    --settings-width: var(--sidebar-width);
    --history-action-center: 26px;
    --history-bg: color-mix(in srgb, var(--bg) 42%, var(--hover));
    --history-motion: 210ms var(--ease-out);
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  .layout:has(:global(.sidebar-resize.dragging)) {
    --history-motion: 0ms;
    cursor: col-resize;
    user-select: none;
  }
  @media (max-width: 699px) {
    .layout {
      --settings-width: 58px;
    }
  }
  .settings-top {
    display: flex;
    align-items: center;
    width: var(--settings-width);
    height: 100%;
    background: var(--history-bg);
    box-shadow: inset -1px 0 var(--line);
  }
  .settings-top .back {
    margin: 0 11px;
  }
  .config header {
    background: var(--bg);
  }
  @media (max-width: 699px) {
    .settings-top {
      width: auto;
      background: none;
      box-shadow: none;
    }
  }
  header {
    height: 48px;
    display: flex;
    align-items: center;
    gap: 3px;
    flex: none;
    padding-left: 0;
    user-select: none;
  }
  .left-actions {
    --button-size: 31px;
    position: relative;
    isolation: isolate;
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    width: 90px;
    height: 100%;
    padding: 0 calc(var(--history-action-center) - var(--button-size) / 2) 0 14px;
    transition: width var(--history-motion);
  }
  /* Slide the divider with the drawer while both buttons stay reachable. */
  .left-actions::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    z-index: -1;
    width: var(--history-width);
    background: var(--history-bg);
    box-shadow: inset -1px 0 var(--line);
    translate: -100% 0;
    transition:
      translate var(--history-motion),
      width var(--history-motion);
  }
  .withHistory:not(.overlay) .left-actions::before {
    translate: none;
  }
  .withHistory:not(.overlay) .left-actions {
    width: var(--history-width);
  }
  .withHistory:not(.overlay) main {
    padding-inline-start: var(--history-width);
  }
  .left-actions .icon {
    width: var(--button-size);
  }
  .left-actions .icon:hover {
    background: var(--line);
  }
  .left-actions:global([data-file-drop]) .new-chat {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  main :global(nav.history)::after {
    content: '';
    position: absolute;
    inset: 5px;
    pointer-events: none;
    border-radius: 9px;
    box-shadow: inset 0 0 0 1px var(--accent);
    background: color-mix(in srgb, var(--accent) 5%, transparent);
    opacity: 0;
    transition: opacity 140ms var(--ease-out);
  }
  main :global(nav.history[data-file-drop])::after {
    opacity: 1;
  }
  .side-button {
    border-radius: 50%;
  }
  .side-button[aria-expanded='true'] {
    color: var(--ink);
    background: var(--hover);
  }
  .landing {
    display: flex;
    min-width: 0;
    flex: 1;
    overflow: auto;
    padding-bottom: min(8vh, 60px);
  }
  .scrim {
    position: absolute;
    inset: 0;
    z-index: 16;
    background: #15151312;
    border-radius: 0;
  }
  .overlay main :global(.history) {
    z-index: 17;
    box-shadow: 6px 10px 24px #0000000c;
  }
  main {
    overflow-x: clip;
    transition: padding-inline-start var(--history-motion);
    flex: 1;
    display: flex;
    min-height: 0;
    position: relative;
  }
  .workspace {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
    container: workspace / inline-size;
  }
  .back {
    font-size: 13px;
    padding: 6px 10px;
    margin: 0 12px;
  }
  .drag {
    flex: 1;
    min-width: 14px;
    align-self: stretch;
  }
  .chat-title {
    display: flex;
    align-items: center;
    gap: inherit;
    min-width: 0;
  }
  .caption {
    padding-inline: 4px;
    transition: padding-left var(--history-motion);
    font-weight: 500;
    font-size: 13px;
  }
  .withHistory:not(.overlay) .caption {
    padding-left: 12px;
  }
  .sys {
    display: flex;
    flex: none;
    align-items: center;
    margin-left: 14px;
    position: relative;
  }
  .sys:before {
    content: '';
    width: 1px;
    height: 16px;
    background: var(--line);
    margin-right: 4px;
  }
  .sys button {
    width: 45px;
    height: 48px;
    border-radius: 0;
    color: var(--muted);
  }
  @media (max-width: 620px) {
    header:has(:global(.controls.header)) .sys {
      margin-left: 3px;
    }
    header:has(:global(.controls.header)) .sys button {
      width: 36px;
    }
  }
  .sys .close:hover {
    background: #ce3028;
    color: white;
  }
  .setup-link {
    padding: 5px 8px;
    color: var(--ink);
    font-weight: var(--heading-weight);
  }
</style>
