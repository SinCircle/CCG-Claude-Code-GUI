<script module lang="ts">
  import { invoke } from '@tauri-apps/api/core'

  // Explorer integration is opt-in. Share the saved preference and any pending
  // write across dialog mounts without launching PowerShell to open Settings.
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
  import { onMount, tick } from 'svelte'
  import {
    X,
    Monitor,
    Sun,
    Moon,
    ChevronRight,
    AlertTriangle,
    LoaderCircle,
    Download,
    Check,
    RotateCw,
    ShieldCheck,
  } from 'lucide-svelte'
  import RunIcon from './RunIcon.svelte'
  import { surface } from './motion'
  import { kernel } from './kernel.svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { builtin } from './actions'
  let dialog: HTMLDialogElement
  let notices = $state<Promise<string>>()
  async function loadNotices() {
    const response = await fetch('/THIRD-PARTY-NOTICES.txt')
    if (!response.ok) throw Error()
    return response.text()
  }
  const names = $derived({
    settings: t('设置', 'Settings'),
    bypass: t('允许跳过权限检查？', 'Bypass permission checks?'),
    trust: t('信任此项目？', 'Trust this project?'),
    context: t('上下文', 'Context usage'),
    native: t('原生 Claude Code', 'Native Claude Code'),
    commands: t('命令与技能', 'Commands and skills'),
    rewind: t('回退', 'Rewind'),
    '': '',
  })
  let preview = $state<any>(),
    pending = $state(false),
    target = $state(''),
    query = $state('')
  const search = $derived(query.trim().replace(/^\//, '').toLowerCase())
  let commands = $derived(
    [...new Map([...(app.caps.commands || []), ...builtin()].map((c) => [c.name, c])).values()].filter(
      (c) => c.name.toLowerCase().includes(search) || c.description?.toLowerCase().includes(search),
    ),
  )
  const categories: Record<string, string> = {
    system_prompt: '系统提示词',
    system_tools: '系统工具',
    system_tools_deferred: '按需加载的工具',
    memory_files: '记忆文件',
    skills: '技能',
    messages: '对话消息',
    autocompact_buffer: '自动压缩预留',
    free_space: '可用空间',
    mcp_tools: 'MCP 工具',
    mcp_instructions: 'MCP 指令',
    agents: '子代理',
    custom_agents: '自定义代理',
    free: '可用空间',
    autocompact: '自动压缩预留',
  }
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
    !kernel.info
      ? t('重新检测 Claude Code', 'Detect Claude Code again')
      : kernel.checkFailed
        ? t('检查失败，单击重试', 'Check failed. Click to retry.')
        : kernel.checking
          ? t('正在检查更新', 'Checking for updates')
          : t('检查更新', 'Check for updates'),
  )
  const usage = $derived(app.modelWindow)
  const ctx = $derived(app.context ?? app.summary)
  let lastMenuClick = -Infinity
  function changeExplorerMenu() {
    const now = performance.now()
    if (menuBusy || now - lastMenuClick < 250) return
    lastMenuClick = now
    void setExplorerMenu(!menuEnabled, app.lang === 'zh')
  }
  function close() {
    if (app.rewindPending) return
    if (app.panel === 'trust') app.trust(false)
    else app.panel = ''
  }
  const selected = $derived(app.checkpoints.find((c) => c.id === target))
  const earlier = $derived(target !== app.checkpoints.at(-1)?.id)
  const canRestore = $derived(!!(preview?.canRewind && preview.filesChanged?.length))
  const hasDraft = $derived(!!(app.draft.text || app.draft.files.length))
  let choice = $state<'files' | 'both' | ''>('')
  let previewError = $state(false)
  onMount(() => {
    dialog.showModal()
    if (app.panel === 'commands') dialog.querySelector('input')?.focus()
    if (app.panel === 'rewind') {
      if (app.rewindTarget) void startRewind(app.rewindTarget)
      else dialog?.querySelector<HTMLButtonElement>('.entry')?.focus()
    }
  })
  async function startRewind(id: string) {
    target = id
    pending = true
    preview = null
    previewError = false
    try {
      preview = await app.control({ subtype: 'rewind_files', user_message_id: id, dry_run: true })
    } catch {
      previewError = true
    } finally {
      pending = false
      await tick()
      dialog?.querySelector<HTMLButtonElement>('.entry:not(:disabled)')?.focus()
    }
  }
  async function applyRewind(mode: 'files' | 'both' | 'conversation') {
    if (pending || app.busy || app.sidePending || (mode !== 'files' && hasDraft)) return
    const session = app
    session.error = ''
    pending = session.rewindPending = true
    let restored = false
    try {
      if (mode !== 'conversation') {
        if (!canRestore) return
        const data = await session.control({
          subtype: 'rewind_files',
          user_message_id: target,
          dry_run: false,
        })
        if (!data?.canRewind) throw new Error(t('未能恢复文件。', 'Could not restore files.'))
        restored = true
      }
      if (mode === 'files') {
        session.note(t('已恢复文件，会话内容保留。', 'Files restored. The conversation is unchanged.'))
        session.panel = ''
      } else await session.rewindConversation(target)
    } catch (e) {
      if (restored) {
        session.panel = ''
        session.fail(
          t('文件已恢复，但对话回退没有完成。', 'Files restored. Conversation rewind did not complete.'),
        )
      } else session.fail(e)
    } finally {
      pending = session.rewindPending = false
    }
  }
  function goBack() {
    if (app.rewindPending) return
    if (pending) {
      close()
      return
    }
    if (choice) choice = ''
    else if (target) {
      target = ''
      preview = null
    } else return close()
    void tick().then(() => dialog?.querySelector<HTMLButtonElement>('.entry:not(:disabled)')?.focus())
  }
  function rewindKeys(e: KeyboardEvent) {
    if (app.panel !== 'rewind' || e.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      goBack()
      return
    }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const options = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.body button:not(:disabled)'))
    const i = options.indexOf(document.activeElement as HTMLButtonElement)
    options[(i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus()
  }
  function put(name: string) {
    app.draft.text = '/' + name + ' ' + app.draft.text
    close()
    requestAnimationFrame(() => document.querySelector('textarea')?.focus())
  }
</script>

<dialog
  bind:this={dialog}
  transition:surface|global={'dialog'}
  onintrostart={() => {
    if (!dialog.open) dialog.showModal()
  }}
  onoutrostart={() => dialog.close()}
  onkeydown={rewindKeys}
  oncancel={(e) => {
    e.preventDefault()
    close()
  }}
  onpointerdown={(e) => {
    if (e.target === dialog) close()
  }}
>
  <div class="pad">
    <div class="top row">
      <h2>{names[app.panel]}</h2>
      <span class="spacer"></span><button class="icon" aria-label={t('关闭', 'Close')} onclick={close}>
        <X size={18} />
      </button>
    </div>
    <div
      class="body"
      class:commands={app.panel === 'commands'}
      class:settings={app.panel === 'settings'}
    >
      {#if app.error}<button class="err" onclick={() => (app.error = '')}>
          {app.error}
          <X size={14} />
        </button>{/if}
      {#if app.panel === 'settings'}
        <div class="line">
          {t('界面语言', 'Language')}
          <div class="seg">
            <button class:on={app.lang === 'zh'} onclick={() => app.setLang('zh')}>简体中文</button>
            <button class:on={app.lang === 'en'} onclick={() => app.setLang('en')}>English</button>
          </div>
        </div>
        <div class="line">
          {t('外观', 'Theme')}
          <div class="seg">
            <button class:on={app.theme === 'system'} onclick={() => app.setTheme('system')}>
              <Monitor size={14} />{t('系统', 'System')}
            </button>
            <button class:on={app.theme === 'light'} onclick={() => app.setTheme('light')}>
              <Sun size={14} />{t('浅色', 'Light')}
            </button>
            <button class:on={app.theme === 'dark'} onclick={() => app.setTheme('dark')}>
              <Moon size={14} />{t('深色', 'Dark')}
            </button>
          </div>
        </div>

        <hr />
        <div class="line explorer-menu">
          <div id="explorer-label" class="ellipsis">
            {t('资源管理器右键菜单', 'Explorer context menu')}
          </div>
          <div class="menu-controls" aria-busy={menuBusy}>
            <div role="status" id="explorer-status">
              {#if menuFailed}{t('切换失败', 'Update failed')}{/if}
            </div>
            <button
              class="menu-switch"
              role="switch"
              aria-labelledby="explorer-label"
              aria-describedby="explorer-status"
              aria-checked={menuTarget ?? menuEnabled}
              aria-disabled={menuBusy}
              onclick={changeExplorerMenu}
            >
              <span class="switch-track">
                <span class="switch-thumb">
                  {#if menuBusy}
                    <LoaderCircle class="spin" size={10} aria-label={t('正在设置', 'Saving')} />
                  {/if}
                </span>
              </span>
            </button>
          </div>
        </div>
        <div class="line notifications">
          <div id="notification-label" class="ellipsis">{t('系统通知', 'System notifications')}</div>
          <button
            class="menu-switch"
            role="switch"
            aria-labelledby="notification-label"
            aria-checked={app.notifications}
            onclick={() => app.setNotifications(!app.notifications)}
          >
            <span class="switch-track"><span class="switch-thumb"></span></span>
          </button>
        </div>
        <div class="line kernel">
          <div class="kernel-name">
            Claude Code
            <span class="kernel-version ellipsis" title={kernel.info?.path}>
              {kernel.info?.version.replace(/\s*\(Claude Code\)$/i, '') ||
                (kernel.missing ? t('未检测到', 'Not found') : kernel.reading ? '…' : '')}
            </span>
          </div>
          <button
            class="icon kernel-check"
            disabled={kernel.reading || kernel.updating || kernel.checking}
            aria-label={checkHint}
            aria-busy={kernel.checking}
            title={checkHint}
            onclick={() => void app.manageCli('check')}
          >
            {#if kernel.checking}
              <RunIcon state="running" label={checkHint} />
            {:else if kernel.checkFailed}
              <AlertTriangle size={15} />
            {:else}
              <RotateCw size={15} />
            {/if}
          </button>
          <button
            class="soft kernel-update"
            class:current={kernel.current}
            disabled={kernel.reading || kernel.updating || kernel.current}
            aria-busy={kernel.updating}
            aria-describedby={updateHint ? 'kernel-detail' : undefined}
            onclick={() => void app.manageCli(kernel.missing ? 'install' : 'update')}
          >
            <span class="kernel-status" aria-live="polite" aria-atomic="true">
              {#if kernel.updating}
                <RunIcon
                  state="running"
                  label={kernel.installing
                    ? t('正在安装 Claude Code', 'Installing Claude Code')
                    : t('正在更新内核', 'Updating Claude Code')}
                />
              {:else if kernel.missing}
                {#if kernel.retry}
                  <RotateCw size={14} />{t('重试安装', 'Retry install')}
                {:else}
                  <Download size={14} />{t('一键安装', 'Install CLI')}
                {/if}
              {:else if kernel.retry}
                <RotateCw size={14} />{t('重试', 'Retry')}
              {:else if kernel.result}
                <Check size={15} />{kernel.result === 'installed'
                  ? t('已安装', 'Installed')
                  : kernel.result === 'updated'
                    ? t('已更新', 'Updated')
                    : kernel.result === 'current'
                      ? t('已是最新', 'Up to date')
                      : t('未变更', 'No change')}
              {:else if kernel.reading && !kernel.info}
                <RunIcon state="running" label={t('正在检测', 'Checking')} />
              {:else if kernel.release?.available}
                <span class="ellipsis">{t('更新至 ', 'Update ')}{kernel.release.latest}</span>
              {:else if kernel.release}
                <Check size={15} />{t('已是最新', 'Up to date')}
              {:else}
                <Download size={14} />{t('更新内核', 'Update CLI')}
              {/if}
            </span>
          </button>
          {#if updateHint}<span id="kernel-detail" role="tooltip">{updateHint}</span>{/if}
        </div>
        <hr />
        <div class="line">{t('展开或收起工具', 'Toggle tool details')}<kbd>Ctrl O</kbd></div>
        <div class="line">{t('切换权限', 'Cycle permissions')}<kbd>Shift Tab / Alt M</kbd></div>
        <div class="line">{t('会话历史', 'Chat history')}<kbd>Ctrl H</kbd></div>
        <div class="line">{t('关闭菜单或中断', 'Dismiss or interrupt')}<kbd>Esc</kbd></div>
        <div class="line">{t('清空草稿或回退', 'Clear draft or rewind')}<kbd>Esc Esc</kbd></div>
        <div class="line">{t('浏览输入历史', 'Input history')}<kbd>↑ ↓</kbd></div>
        <div class="line">{t('搜索会话', 'Search chats')}<kbd>Ctrl K</kbd></div>
        <div class="line">
          {t('打开侧聊或收起右栏', 'Open side chat or close panel')}<kbd>Ctrl B</kbd>
        </div>
        <div class="line">{t('新会话', 'New chat')}<kbd>Ctrl N</kbd></div>
        {#if import.meta.env.PROD}
          <hr />
          <details
            class="notices"
            ontoggle={(e) => {
              if (e.currentTarget.open) notices ??= loadNotices()
            }}
          >
            <summary><ChevronRight size={14} />{t('第三方许可', 'Third-party licenses')}</summary>
            {#if notices}
              {#await notices}
                <RunIcon state="running" label={t('正在读取', 'Loading')} />
              {:then text}
                <pre>{text}</pre>
              {:catch}
                <p>{t('无法读取第三方许可。', 'Unable to load third-party licenses.')}</p>
              {/await}
            {/if}
          </details>
        {/if}
      {:else if app.panel === 'trust'}
        <div class="callout"><ShieldCheck size={17} />{app.cwd}</div>
        <p>
          {t(
            'Claude Code 启动时会加载此目录中的项目配置，可能运行钩子并连接 MCP 服务器。仅在你信任其来源时继续。',
            'Claude Code may run project hooks and connect to MCP servers on startup. Continue only if you trust this folder.',
          )}
        </p>
        <div class="end">
          <button class="soft" onclick={close}>{t('取消', 'Cancel')}</button><button
            class="primary"
            onclick={() => app.trust(true)}
          >
            {t('信任此目录并继续', 'Trust folder and continue')}
          </button>
        </div>
      {:else if app.panel === 'bypass'}
        <div class="callout"><AlertTriangle size={17} />{app.cwd}</div>
        <p>
          {t(
            'Claude Code 可以直接执行命令、编辑和删除文件，无需逐次确认。在所有已信任的项目中新建或恢复会话时，都将沿用此模式，直到你手动选择其他权限模式。请仅在隔离环境中使用。',
            'Claude Code can run commands, edit and delete files without asking. New and resumed sessions in all trusted projects will use this mode until you choose another. Use only in an isolated environment.',
          )}
        </p>
        <div class="end">
          <button class="soft" onclick={close}>{t('取消', 'Cancel')}</button>
          <button
            class="primary danger"
            onclick={() => {
              close()
              void app.configure('permission', 'bypassPermissions')
            }}
          >
            {t('允许并全局记住', 'Allow and remember globally')}
          </button>
        </div>
      {:else if app.panel === 'native'}
        <p>
          {t(
            '在当前窗口中启动原生 Claude Code。切回图形界面会结束终端进程，并尝试从本机历史恢复同一会话。请先完成终端里的任务。',
            'Open the native CLI in this window. Returning ends the terminal process and reloads the saved conversation. Finish any running work first.',
          )}
        </p>
        <div class="end">
          <button class="soft" onclick={close}>{t('取消', 'Cancel')}</button><button
            class="primary"
            disabled={app.fork || app.busy}
            onclick={() => app.native()}
          >
            {t('进入原生模式', 'Open native mode')}
          </button>
        </div>
      {:else if app.panel === 'commands'}
        <input
          aria-label={t('搜索命令或技能', 'Find commands and skills')}
          bind:value={query}
          placeholder={t('搜索命令或技能', 'Find commands and skills')}
        />
        {#each commands as c}
          <button class="entry item" onclick={() => put(c.name)}>
            <span>/{c.name}</span><small>{c.description || ''}</small>
          </button>
        {:else}
          <p class="no-matches" role="status">
            {t('没有匹配的命令或技能', 'No matching commands or skills')}
          </p>
        {/each}
      {:else if app.panel === 'context'}
        <div class="line usage-total">
          <span>
            {usage.estimated ? t('估算占用', 'Estimated usage') : t('当前占用', 'Current usage')}
          </span>
          <b>
            {usage.percent == null
              ? '—'
              : (usage.percent === 0 && usage.used ? '<1' : usage.percent) + '%'}
          </b>
        </div>
        <div class="meter"><i style:width={(usage.ratio ?? 0) * 100 + '%'}></i></div>
        {#if usage.used !== null}
          <p>
            {usage.used.toLocaleString()}{usage.max ? ' / ' + usage.max.toLocaleString() : ''} tokens
          </p>
        {/if}
        <hr />
        {#each (ctx?.categories || []).filter((c: any) => !c.isDeferred && typeof c.tokens === 'number' && c.tokens > 0) as c}
          <div class="line part">
            {app.lang === 'zh' ? categories[c.id] || c.name : c.name}<span>
              {c.tokens.toLocaleString()}
            </span>
          </div>
        {:else}
          {#if !app.contextBusy}<p>{t('尚无上下文明细', 'No context breakdown available yet')}</p>{/if}
        {/each}
        {#if app.contextBusy}
          <div class="line"><LoaderCircle class="spin" size={16} />{t('分析中…', 'Analyzing…')}</div>
        {:else if !app.context}
          <div class="line more-context">
            <small>
              {t(
                '精确分析可能向当前模型服务发送内容以统计词元。',
                'Detailed analysis may send content to your provider to count tokens.',
              )}
            </small>
            <button class="secondary" onclick={() => app.refreshContext(true)}>
              {t('精确分析', 'Analyze')}
            </button>
          </div>
        {/if}
      {:else if app.panel === 'rewind'}
        {#if selected}
          <p class="ellipsis">{selected.title}</p>
          {#if pending}<p>
              {app.rewindPending ? t('正在回退…', 'Rewinding…') : t('正在检查文件…', 'Checking files…')}
            </p>
          {:else}
            {#if canRestore}
              <pre>{preview.filesChanged.join('\n')}</pre>
            {:else}<p>
                {previewError || !preview?.canRewind
                  ? t('没有可用的文件快照。', 'No file snapshot available.')
                  : t('没有需要恢复的文件。', 'No tracked changes.')}
              </p>{/if}
            {#if earlier && choice !== 'files'}
              <p>
                {t(
                  '将从这条消息之前开始新会话，原会话保留。',
                  'Continue in a new chat before this prompt. The original is kept.',
                )}
              </p>
            {/if}
            {#if choice}
              <div class="callout">
                <AlertTriangle size={16} />{t(
                  '恢复这些文件会覆盖之后的修改，包括你手动做的修改。',
                  'Restoring these files overwrites later changes, including your own edits.',
                )}
              </div>
              <div class="end">
                <button class="soft" onclick={goBack}>{t('返回', 'Back')}</button>
                <button class="primary danger" onclick={() => choice && applyRewind(choice)}>
                  {choice === 'both'
                    ? t('恢复文件和对话', 'Restore files and conversation')
                    : t('仅恢复文件', 'Restore files only')}
                </button>
              </div>
            {:else}
              {#if hasDraft}<p>
                  {t(
                    '请先保存或清空输入框里的草稿，再回退对话。',
                    'Save or clear the draft before rewinding the conversation.',
                  )}
                </p>{/if}
              <button
                class="entry restore-chat"
                disabled={hasDraft}
                onclick={() => applyRewind('conversation')}
              >
                {t('仅回退对话', 'Restore conversation only')}<ChevronRight size={15} />
              </button>
              {#if canRestore}
                <button class="entry restore-files" onclick={() => (choice = 'files')}>
                  {t('仅恢复文件', 'Restore files only')}<ChevronRight size={15} />
                </button>
                <button class="entry restore-both" disabled={hasDraft} onclick={() => (choice = 'both')}>
                  {t('恢复文件和对话', 'Restore files and conversation')}<ChevronRight size={15} />
                </button>
              {/if}
              <button class="soft" onclick={goBack}>{t('返回', 'Back')}</button>
            {/if}
          {/if}
        {:else}
          <p>
            {t(
              '选择一条消息，回到发送它之前。',
              'Choose a prompt to return to the point before it was sent.',
            )}
          </p>
          {#each app.checkpoints.slice().reverse() as c}
            <button class="entry" disabled={app.busy || pending} onclick={() => startRewind(c.id)}>
              <span class="ellipsis">{c.title}</span><ChevronRight size={15} />
            </button>
          {:else}<p>{t('没有可回退的消息', 'No prompts yet')}</p>{/each}
        {/if}
      {/if}
    </div>
  </div>
</dialog>

<style>
  dialog {
    color: var(--ink);
    --veil: #26231c38;
  }
  .pad {
    border: 1px solid var(--line);
    border-radius: 20px;
    width: min(92vw, 482px);
    background: var(--panel);
    box-shadow: 0 24px 90px #0002;
    overflow: hidden;
    padding: 20px 12px 20px 23px;
    translate: 0 7px;
    scale: 0.986;
    transition:
      translate var(--modal-time) var(--ease-out),
      scale var(--modal-time) var(--ease-out);
  }
  dialog[open] .pad {
    translate: 0 0;
    scale: 1;
  }
  @starting-style {
    dialog[open] .pad {
      translate: 0 7px;
      scale: 0.986;
    }
  }
  .err {
    color: var(--red);
    padding: 5px 7px;
    white-space: pre-line;
    word-break: break-word;
    text-align: left;
    font-size: 13px;
  }
  .top {
    padding-right: 6px;
    margin-bottom: 12px;
  }
  h2 {
    font-size: 18px;
    font-weight: 600;
  }
  .body {
    overflow: auto;
    max-height: 68vh;
    padding-right: 11px;
    overflow-wrap: anywhere;
  }
  p,
  small {
    font-size: 13px;
    color: var(--muted);
    line-height: 1.7;
    white-space: pre-wrap;
    margin: 6px 0;
  }
  .body.settings {
    max-height: 72vh;
  }
  .settings .line {
    min-height: 36px;
  }
  .settings .line:has(.seg) {
    min-height: 40px;
  }
  .notices summary {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    cursor: pointer;
    font-size: 13px;
    color: var(--muted);
  }
  .notices summary:hover {
    color: var(--ink);
  }
  .notices summary :global(svg) {
    transition: rotate 180ms var(--ease-out);
  }
  .notices[open] summary :global(svg) {
    rotate: 90deg;
  }
  .notices pre {
    font: 12px/1.65 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    margin: 8px 0 0;
  }
  .explorer-menu,
  .notifications {
    height: 40px;
  }
  .menu-controls {
    display: grid;
    grid-template-columns: auto 36px;
    align-items: center;
    justify-items: center;
    gap: 8px;
    flex: none;
  }
  #explorer-status {
    display: flex;
    justify-self: end;
    font-size: 13px;
    color: var(--red);
    white-space: nowrap;
  }
  /* Keep the hit target larger than the visible track. */
  button.menu-switch {
    width: 36px;
    height: 32px;
    justify-content: flex-end;
    background: transparent;
    outline: none;
    opacity: 1;
  }
  .menu-switch[aria-disabled='true'] {
    cursor: progress;
  }
  .switch-track {
    display: flex;
    align-items: center;
    width: 32px;
    height: 18px;
    border-radius: 999px;
    padding: 2px;
    background: color-mix(in srgb, var(--ink) 29%, var(--panel));
    transition: background-color 160ms ease;
  }
  .menu-switch[aria-checked='true'] .switch-track {
    background: var(--ink);
  }
  .menu-switch:enabled:hover .switch-track {
    background: color-mix(in srgb, var(--ink) 40%, var(--panel));
  }
  .menu-switch:enabled[aria-checked='true']:hover .switch-track {
    background: color-mix(in srgb, var(--ink) 86%, var(--panel));
  }
  .menu-switch:focus-visible .switch-track {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .switch-thumb {
    display: grid;
    place-items: center;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--panel);
    box-shadow: 0 1px 2px #0002;
    transition: transform 180ms cubic-bezier(0.25, 0.8, 0.25, 1);
  }
  .switch-thumb :global(.spin) {
    transition: opacity 80ms ease 180ms;
    @starting-style {
      opacity: 0;
    }
  }
  .menu-switch[aria-checked='true'] .switch-thumb {
    transform: translateX(14px);
  }
  .kernel {
    position: relative;
  }
  .kernel-name {
    display: flex;
    align-items: center;
    min-width: 0;
    flex: 1;
    white-space: nowrap;
  }
  .kernel-version {
    flex: 1;
    height: 20px;
    line-height: 20px;
    color: var(--muted);
    font-size: 13px;
    margin-left: 5px;
    font-variant-numeric: tabular-nums;
    user-select: text;
  }
  button.kernel-update {
    flex: 0 0 106px;
    height: 30px;
    padding: 4px 8px;
    font-size: 13px;
  }
  button.kernel-update.current {
    background: transparent;
    color: var(--muted);
    opacity: 1;
  }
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
  pre {
    font: 12px/1.7 var(--mono);
    user-select: text;
    white-space: pre-wrap;
  }
  .line,
  .entry,
  .end,
  .callout {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 43px;
    justify-content: space-between;
  }
  .line > span {
    text-align: right;
    color: var(--muted);
    max-width: 80%;
  }
  .line b {
    font-weight: var(--heading-weight);
  }
  .line.usage-total {
    font-size: 16px;
  }
  .usage-total b {
    font-size: 20px;
  }
  .meter {
    height: 6px;
    border-radius: 8px;
    background: var(--hover);
    overflow: hidden;
  }
  .meter i {
    display: block;
    height: 100%;
    border-radius: 8px;
    background: var(--accent);
  }
  .line.part {
    min-height: 32px;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  .more-context {
    margin-top: 15px;
    border-top: 1px solid var(--line);
    padding-top: 10px;
  }
  .more-context small {
    font-size: 12px;
  }
  .seg {
    background: var(--hover);
    border-radius: 9px;
    padding: 3px;
    display: flex;
  }
  .seg button {
    font-size: 13px;
    color: var(--muted);
    padding: 4px 10px;
    border-radius: 7px;
  }
  .seg .on {
    background: var(--panel);
    color: var(--ink);
    box-shadow: 0 1px 4px #0001;
  }

  hr {
    border: 0;
    border-bottom: 1px solid var(--line);
    margin: 12px 0;
  }
  .end {
    justify-content: end;
    margin-top: 20px;
  }
  .callout {
    justify-content: start;
    padding: 10px 12px;
    background: var(--hover);
    border-radius: 10px;
    margin-bottom: 12px;
    word-break: break-word;
  }
  .entry {
    width: 100%;
    text-align: left;
    padding: 7px 9px;
    white-space: normal;
  }
  .commands {
    height: min(460px, 60vh);
    scroll-padding-top: 48px;
  }
  .commands input {
    position: sticky;
    top: 0;
    background: var(--panel);
  }
  .commands input:focus {
    border-color: var(--subtle);
  }
  .no-matches {
    margin: 28px 0;
    text-align: center;
  }
  .item {
    align-items: start;
    flex-direction: column;
    gap: 0;
  }
  .item small {
    font-size: 12px;
    margin: 0;
  }
  input {
    width: 100%;
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 8px;
    margin: 0 0 5px;
  }
</style>
