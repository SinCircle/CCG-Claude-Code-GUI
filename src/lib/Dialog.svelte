<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { X, ChevronRight, AlertTriangle, LoaderCircle, ShieldCheck } from 'lucide-svelte'
  import { surface } from './motion'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  import { builtin } from './actions'
  let dialog: HTMLDialogElement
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
  const usage = $derived(app.modelWindow)
  const ctx = $derived(app.context ?? app.summary)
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
  class="modal"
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
    <div class="body" class:commands={app.panel === 'commands'}>
      {#if app.error}<button class="err" onclick={() => (app.error = '')}>
          {app.error}
          <X size={14} />
        </button>{/if}
      {#if app.panel === 'trust'}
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
