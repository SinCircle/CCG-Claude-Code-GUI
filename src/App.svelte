<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import {
    PanelLeft,
    SquarePen,
    Settings2,
    Minus,
    Square,
    X,
    ChevronLeft,
    Terminal as TerminalIcon,
    Copy,
    AlertCircle,
    PanelRight,
    Maximize2,
    Minimize2,
  } from 'lucide-svelte'
  import { ui, t, desktop } from './lib/session.svelte'
  const app = $derived(ui.app)
  import { basename, normalize } from './lib/claude'
  import History from './lib/History.svelte'
  import Recent from './lib/Recent.svelte'
  import Dialog from './lib/Dialog.svelte'
  import Chat from './lib/Chat.svelte'
  import SidePanel from './lib/SidePanel.svelte'
  import ContextMenu from './lib/ContextMenu.svelte'
  import ImageViewer from './lib/ImageViewer.svelte'
  import { resumeLaunches } from './lib/session.svelte'
  $effect(() => {
    if (!app.panel) resumeLaunches()
  })
  const osTheme = matchMedia('(prefers-color-scheme:dark)')
  let dark = $state(osTheme.matches)
  let max = $state(false)
  const win = desktop ? getCurrentWindow() : null
  let width = $state(innerWidth)
  const history = $derived(app.view !== 'native' && app.historyOpen)
  const overlay = $derived(width < 800 || (!!app.side && width < 1160))
  const sideLabel = $derived(app.side ? t('收起侧栏', 'Close panel') : t('侧聊', 'Side chat'))
  const expandLabel = $derived(
    app.sideExpanded ? t('还原侧栏', 'Restore panel') : t('最大化侧栏', 'Maximize panel'),
  )
  function openLink(event: MouseEvent) {
    const path =
      event.target instanceof Element &&
      event.target.closest<HTMLElement>('.file-link[data-file-path]')?.dataset.filePath
    if (path && !event.defaultPrevented && !app.panel) app.openDocument(path)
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
  function closeHistory() {
    app.setHistoryVisible(false)
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({ preventScroll: true })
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
  const unread = $derived(ui.status.unread)
  const name = $derived(basename(project))
  const sessionTitle = $derived(app.title.trim())
  const caption = $derived(sessionTitle || name || (app.view === 'chat' ? t('新会话', 'New chat') : ''))
  const winTitle = $derived(summary || app.title || name || 'CCG')
  function switchFolder(step: number) {
    const i = folders.indexOf(app)
    const next = folders[(i + step + folders.length) % folders.length]
    if (next) void app.switchTo(next)
  }
  $effect(() => {
    document.documentElement.classList.toggle(
      'dark',
      app.theme === 'system' ? dark : app.theme === 'dark',
    )
    document.documentElement.lang = app.lang === 'zh' ? 'zh-CN' : 'en'
  })
  $effect(() => {
    void win?.setTitle(winTitle)
  })
  $effect(() => {
    if (desktop)
      void invoke('tray_status', {
        title: summary ? 'CCG · ' + summary : 'CCG',
        unread,
        lang: app.lang,
      }).catch((e) => console.warn('Tray status unavailable', e))
  })
  onMount(() => {
    const update = () => (dark = osTheme.matches)
    osTheme.addEventListener('change', update)
    const unlisten = win?.onResized(async () => {
      max = await win!.isMaximized()
    })
    app.boot().catch((e) => {
      app.fail(e)
      app.loading = false
      app.booting = false
    })
    return () => {
      osTheme.removeEventListener('change', update)
      void unlisten?.then((f) => f())
    }
  })
  function shortcuts(e: KeyboardEvent) {
    if (e.isComposing || e.defaultPrevented || e.keyCode === 229) return
    if (e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')) {
      e.preventDefault()
      if (!app.panel && (history || app.view === 'history')) void app.refresh()
      return
    }
    if (e.key === 'Escape' && app.panel) {
      e.preventDefault()
      if (app.rewindPending) return
      app.panel === 'trust' ? app.trust(false) : (app.panel = '')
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
    if (!e.ctrlKey) return
    const k = e.key.toLowerCase()
    if (k === 'tab' && folders.length > 1) {
      e.preventDefault()
      switchFolder(e.shiftKey ? -1 : 1)
      return
    }
    if (k === 'q' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      if (desktop) void app.exit().catch(app.fail)
      return
    }
    if (k === 'b' && app.view === 'chat' && !e.altKey && !e.shiftKey) {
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
      if (!history) app.history(app.view === 'history' ? app.scope : '')
      void tick().then(() => {
        const input = document.querySelector<HTMLInputElement>('.history .searchbox input')
        input?.focus()
        input?.select()
      })
    }
    if (k === 'w') {
      e.preventDefault()
      void win?.close()
    }
  }
</script>

<svelte:window onclick={openLink} onkeydown={shortcuts} bind:innerWidth={width} />
<div class="layout" class:invisible={app.booting} class:withHistory={history} class:overlay>
  <header data-tauri-drag-region>
    {#if app.view === 'native'}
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
        </button>
        <button class="icon" title={t('新会话', 'New chat') + '  Ctrl+N'} onclick={() => app.newChat()}>
          <SquarePen size={17} />
        </button>
      </div>
      {#if caption}
        <div class="caption ellipsis" title={sessionTitle || project || caption} data-tauri-drag-region>
          {caption}
        </div>
      {/if}
    {/if}
    <div class="drag" data-tauri-drag-region></div>
    {#if app.view === 'chat'}
      {#if app.side}
        <button
          class="icon expand-panel"
          aria-label={expandLabel}
          title={expandLabel}
          onclick={() => (app.sideExpanded = !app.sideExpanded)}
        >
          {#if app.sideExpanded}<Minimize2 size={15} />{:else}<Maximize2 size={15} />{/if}
        </button>
      {/if}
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
        disabled={app.busy || !!app.editing || !!app.sidePending || app.status === 'starting'}
        title={t('原生 Claude Code', 'Native Claude Code')}
        onclick={() => app.show('native')}
      >
        <TerminalIcon size={17} />
      </button>
    {/if}
    <button class="icon" title={t('设置', 'Settings') + '  Ctrl+,'} onclick={() => app.show('settings')}>
      <Settings2 size={18} />
    </button>
    <div class="sys">
      <button aria-label={t('最小化', 'Minimize')} onclick={() => win?.minimize()}>
        <Minus size={15} />
      </button>
      <button aria-label={t('最大化', 'Maximize')} onclick={() => win?.toggleMaximize()}>
        {#if max}<Copy size={12} />{:else}<Square size={12} />{/if}
      </button>
      <button
        class="close"
        title={t('隐藏到托盘 · Ctrl+Q 完全退出', 'Hide to tray · Ctrl+Q to quit')}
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
    <main class:split={app.side || history}>
      {#if history}
        {#if overlay}<button
            class="scrim"
            aria-label={t('收起历史', 'Close history')}
            onclick={closeHistory}
          ></button>{/if}
        <History />
      {/if}
      {#if app.view === 'history'}
        <div class="landing"><Recent /></div>
      {:else}
        {#key app.key}
          <Chat />
          {#if app.side}<SidePanel />{/if}
        {/key}
      {/if}
    </main>
  {/if}
</div>
{#if app.panel}{#key app.panel}<Dialog />{/key}{/if}
<ContextMenu />
<ImageViewer />
{#if app.error && !app.panel}
  <div class="toast" role="alert">
    <AlertCircle size={18} />
    <div>{app.error}</div>
    <button class="icon" aria-label={t('关闭', 'Close')} onclick={() => (app.error = '')}>
      <X size={16} />
    </button>
  </div>
{/if}

<style>
  .invisible {
    visibility: hidden;
  }
  .layout {
    --history-width: clamp(244px, 25vw, 296px);
    --history-bg: color-mix(in srgb, var(--bg) 42%, var(--hover));
    height: 100%;
    display: flex;
    flex-direction: column;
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
    display: flex;
    flex: none;
    align-items: center;
    gap: 3px;
    height: 100%;
    padding: 0 10px 0 14px;
  }
  .withHistory:not(.overlay) .left-actions {
    background: var(--history-bg);
    border-right: 1px solid var(--line);
    flex: 0 0 var(--history-width);
    justify-content: space-between;
  }
  .withHistory:not(.overlay) main {
    --history-space: var(--history-width);
  }
  .left-actions .icon:hover {
    background: var(--line);
  }
  .side-button,
  .expand-panel {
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
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 17;
    box-shadow: 6px 10px 24px #0000000c;
  }
  main {
    flex: 1;
    display: flex;
    min-height: 0;
    position: relative;
  }
  main.split {
    --gutter: clamp(31px, 3vw, 44px);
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
  .caption {
    padding-inline: 4px;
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
  .sys .close:hover {
    background: #ce3028;
    color: white;
  }
  .toast {
    position: fixed;
    display: flex;
    align-items: center;
    gap: 10px;
    z-index: 120;
    top: 54px;
    left: 50%;
    transform: translateX(-50%);
    width: max-content;
    max-width: min(680px, 94vw);
    padding: 9px 10px 9px 15px;
    border: 1px solid var(--line);
    border-radius: 13px;
    background: var(--panel);
    color: var(--red);
    box-shadow: var(--menu-shadow);
    font-size: 13px;
  }
  .toast div {
    overflow-wrap: anywhere;
    max-height: 30vh;
    overflow: auto;
    white-space: pre-line;
  }
</style>
