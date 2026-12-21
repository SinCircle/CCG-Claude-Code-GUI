<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { ArrowUp, ChevronLeft, ChevronRight, History, RefreshCw, UsersRound } from 'lucide-svelte'
  import {
    agentAnswer,
    agentLabel,
    agentReceipt,
    agentRows,
    workflowAgent,
    runningAgents,
    type AgentFile,
    type AgentView,
  } from './agents'
  import { ui, desktop, t } from './session.svelte'
  const app = $derived(ui.app)
  import { basename, modelName } from './claude'
  import TaskMetrics from './TaskMetrics.svelte'
  import { disclose } from './motion'
  import { outputText } from './fold/feed'
  import { toolName } from './fold/detail'
  import Timeline from './fold/Timeline.svelte'
  import Markdown from './fold/Markdown.svelte'
  import Copy from './fold/Copy.svelte'

  import StopAction from './StopAction.svelte'
  import RunIcon from './RunIcon.svelte'
  import { workerLabel, type WorkflowView } from './workflows'
  let { workflow }: { workflow?: WorkflowView } = $props()
  const scope = $derived(workflow?.runId)
  const backLabel = $derived(
    workflow ? t('返回工作流', 'Back to workflow') : t('全部子代理', 'All subagents'),
  )

  let files = $state.raw<AgentFile[]>([])
  let logs = $state.raw<{ events: any[]; truncated: boolean }>()
  let listIssue = $state(false)
  let logIssue = $state(false)
  let loading = $state(false)
  let revision = $state(0)
  let stopping = $state('')
  let showHistory = $state<boolean>()
  let detailsFor = $state('')
  let activityFor = $state('')
  let rows = $state.raw<AgentView[]>([])
  const active = $derived(app.side === (workflow ? 'workflows' : 'agents'))
  const watch = $derived(
    active && (workflow ? workflow.state === 'running' : app.busy || runningAgents(app.tasks) > 0),
  )
  const positions = new Map<string, number>()
  let catalog = ''
  let loadedKey = ''
  // Keep the currently rendered list and transcript intact while another
  // tab is visible. Avoid rescanning the full stream on every hidden delta.
  $effect.pre(() => {
    if (!active) return
    const directory = app.id + '/' + (scope ?? '')
    if (catalog !== directory) {
      catalog = directory
      files = []
      logs = undefined
      loadedKey = ''
      positions.clear()
      detailsFor = activityFor = ''
      showHistory = undefined
    }
    if (!workflow) rows = agentRows(app.events, app.tasks, files, app.busy)
  })
  const find = (id?: string) =>
    id ? rows.find((row) => row.key === id || row.id === id || row.taskId === id) : undefined
  // Keep children with their parent when both are in the same section.
  // Unmatched or cyclic references should never make a row disappear.
  function hierarchy(items: AgentView[]) {
    const children = new Map<AgentView, AgentView[]>()
    const roots: AgentView[] = []
    const index = new Map<string, AgentView>()
    for (const row of items) for (const id of [row.key, row.id, row.taskId]) if (id) index.set(id, row)
    for (const row of items) {
      const parent = row.parent && index.get(row.parent)
      if (!parent) roots.push(row)
      else {
        if (!children.has(parent)) children.set(parent, [])
        children.get(parent)!.push(row)
      }
    }
    const ordered: { row: AgentView; depth: number }[] = []
    const seen = new Set<AgentView>()
    function append(row: AgentView, depth = 0) {
      if (seen.has(row)) return
      seen.add(row)
      ordered.push({ row, depth })
      for (const child of children.get(row) ?? []) append(child, depth + 1)
    }
    for (const row of roots) append(row)
    for (const row of items) append(row)
    return ordered
  }
  const groups = $derived.by(() => {
    const live: AgentView[] = []
    const history: AgentView[] = []
    for (const row of rows) {
      if (row.status === 'running' || row.status === 'paused') live.push(row)
      else history.push(row)
    }
    return [
      { history: false, title: t('当前子代理', 'Active subagents'), entries: hierarchy(live) },
      { history: true, title: t('历史记录', 'History'), entries: hierarchy(history) },
    ].filter((group) => group.entries.length)
  })
  const historyOpen = $derived(showHistory ?? groups.length === 1)
  const selected = $derived(
    workflow ? workflowAgent(workflow, app.workflowWorker, files) : find(app.agentId),
  )
  const parent = $derived(find(selected?.parent))
  const useLive = $derived(selected?.status === 'running' && !!selected.events.length)
  const file = $derived(useLive ? undefined : selected?.file)
  const transcript = $derived(logs?.events.length && !useLive ? logs.events : (selected?.events ?? []))
  const prompt = $derived.by(() => {
    const first = transcript[0]
    const content = first?.message?.content
    return first?.type === 'user' && typeof content === 'string' ? content : selected?.prompt
  })
  const events = $derived.by(() => {
    const first = transcript[0]
    if (
      prompt &&
      first?.type === 'user' &&
      (first.message.content === prompt ||
        (Array.isArray(first.message.content) &&
          first.message.content.length === 1 &&
          first.message.content[0].text === prompt))
    ) {
      return transcript.slice(1)
    }
    return transcript
  })
  function assistantText(event: any) {
    if (event?.type !== 'assistant') return ''
    const blocks = event.message?.content
    if (typeof blocks === 'string') return blocks.trim()
    if (!Array.isArray(blocks) || blocks.some((b) => b?.type !== 'text')) return ''
    return blocks
      .map((b) => b.text)
      .join('\n')
      .trim()
  }
  const lastText = $derived(assistantText(events.at(-1)))
  // Only move a complete, final text reply above its history. If the tool
  // returned a different answer, keep the full transcript available.
  const answer = $derived.by(() => {
    if (!selected || ['running', 'paused'].includes(selected.status)) return ''
    const result =
      selected.output && !agentReceipt(selected.output)
        ? agentAnswer(outputText(selected.output, app.lang, selected.error))
        : ''
    if (result && !/^(?:已完成|completed|done)[.!。]?$/i.test(result)) return result
    if (selected.status === 'completed' && lastText) return lastText
    return ''
  })
  const activity = $derived(answer && answer === lastText ? events.slice(0, -1) : events)
  const selectedProgress = $derived.by(() => {
    if (!selected) return ''
    const value = progress(selected)
    if (!value || value === answer || value === lastText || value === prompt) return ''
    if (events.slice(-5).some((event) => assistantText(event) === value)) return ''
    if (selected.status === 'completed' && (answer || events.length)) return ''
    if (!selected.progress && events.length) return ''
    return value
  })

  // Only inspect local files while the panel is visible. Read full contents
  // for the selected subagent alone, never a CLI-supplied output_file path.
  $effect(() => {
    if (!active) return
    const sessionId = app.id
    const live = watch
    void revision
    let stale = false
    let timer: number | undefined
    const workflowRunId = scope
    if (!desktop || !sessionId || workflowRunId === '') return
    async function load() {
      try {
        const records = await invoke<AgentFile[]>('list_agents', { sessionId, workflowRunId })
        if (stale) return
        files = records
        listIssue = false
      } catch {
        if (!stale) listIssue = true
      }
      if (!stale && live) timer = window.setTimeout(load, 3000)
    }
    void load()
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  })
  const diskKey = $derived(
    file
      ? [app.id, file.id, file.workflowRunId ?? '', file.modified, file.bytes, revision].join('/')
      : '',
  )
  $effect(() => {
    if (!active || diskKey === loadedKey) return
    const key = diskKey
    const [sessionId, agentId, workflowRunId] = key.split('/')
    let stale = false
    if (loadedKey && !loadedKey.startsWith(sessionId + '/' + agentId + '/' + workflowRunId + '/')) {
      logs = undefined
      loadedKey = ''
    }
    logIssue = false
    loading = false
    if (!sessionId || !agentId) return
    loading = true
    invoke<{ events: any[]; truncated: boolean }>('read_agent', {
      sessionId,
      agentId,
      workflowRunId: workflowRunId || undefined,
    })
      .then((value) => {
        if (!stale) {
          logs = value
          loadedKey = key
        }
      })
      .catch(() => {
        if (!stale) logIssue = true
      })
      .finally(() => {
        if (!stale) loading = false
      })
    return () => {
      stale = true
    }
  })

  function name(row: AgentView) {
    if (workflow && row.title && row.type) return workerLabel(row.type, row.title)
    return agentLabel(row.name, row.title) || t('子代理', 'Subagent')
  }
  function progress(row: AgentView) {
    if (row.status === 'running') {
      const live =
        row.taskId &&
        app.background.find((item) => item.category === 'agents' && item.target === row.taskId)
      if (live && live.detail && live.detail !== name(row)) return live.detail
      const action = agentLabel(row.action)
      if (action && action !== name(row)) return action
    }
    const text = agentLabel(row.progress)
    if (
      text &&
      text !== name(row) &&
      !/^(?:completed|failed|stopped|running|已完成|运行中)$/i.test(text) &&
      !/^(?:cd |(?:powershell|pwsh|python|node|bash|cmd)(?:\.exe)?\s|https?:\/\/)|[\r\n]| && /i.test(
        text,
      )
    ) {
      if (/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(text)) return basename(text)
      return text
    }
    return row.status === 'running' && row.lastTool ? toolName(row.lastTool, app.lang) : ''
  }
  function role(row: AgentView) {
    const type = agentLabel(row.type)
    return type && type !== name(row) ? type : ''
  }
  function status(row: AgentView) {
    switch (row.status) {
      case 'running':
        return row.background ? t('后台运行', 'In background') : t('运行中', 'Running')
      case 'completed':
        return t('已完成', 'Completed')
      case 'stopped':
        return t('已停止', 'Stopped')
      case 'paused':
        return t('已暂停', 'Paused')
      default:
        return t('历史记录', 'History')
    }
  }
  function calls(row: AgentView) {
    const n = row.usage?.tool_uses ?? (row.toolCount || (row.key === selected?.key ? archiveTools : 0))
    return n ? n + t(' 次调用', n === 1 ? ' tool call' : ' tool calls') : ''
  }
  function subtitle(row: AgentView) {
    if (row.status !== 'running') return ''
    const action = progress(row)
    return action && action !== name(row) && action !== role(row)
      ? action
      : row.title !== name(row)
        ? row.title || ''
        : ''
  }
  function info(row: AgentView) {
    const values = [
      row.model && modelName(row.model),
      answer && activity.length ? '' : calls(row),
      row.title,
    ]
    return values.filter((s) => s && s !== role(row) && s !== name(row)).join(' · ')
  }
  function keepScroll(node: HTMLElement, key: string) {
    const save = () => {
      if (active && node.clientHeight) positions.set(key, node.scrollTop)
    }
    const observer = new ResizeObserver(() => {
      const y = positions.get(key)
      if (active && node.clientHeight && y && !node.scrollTop) node.scrollTop = y
    })
    observer.observe(node)
    node.addEventListener('scroll', save)
    return {
      destroy() {
        observer.disconnect()
        node.removeEventListener('scroll', save)
      },
    }
  }
  const archiveTools = $derived.by(() => {
    if (!logs || logs.truncated || useLive) return 0
    let total = 0
    for (const event of logs.events) {
      if (event.type !== 'assistant' || !Array.isArray(event.message?.content)) continue
      for (const block of event.message.content) if (block.type === 'tool_use') total++
    }
    return total
  })
  function show(id = '') {
    if (workflow) app.workflowWorker = ''
    else app.openAgent(id)
  }
  async function stop(row: AgentView) {
    const id = row.taskId
    if (!id || app.status !== 'ready' || !app.tasks[id] || stopping) return
    stopping = id
    try {
      await app.control({ subtype: 'stop_task', task_id: id })
    } catch {
      app.fail(
        t(
          '未能停止这个子代理，请检查连接后重试。',
          'Cannot stop this subagent. Check your connection and retry.',
        ),
      )
    } finally {
      stopping = ''
    }
  }
</script>

{#snippet statusIcon(row: AgentView)}
  {#if row.status !== 'completed'}<RunIcon state={row.status} label={status(row)} />{/if}
{/snippet}

{#snippet retry()}
  {#if listIssue || (selected && logIssue)}
    <button class="retry" onclick={() => revision++}>
      <RefreshCw size={13} />{t('重新读取历史', 'Retry history')}
    </button>
  {/if}
{/snippet}

<div class="agents">
  {#if selected}
    {@const row = selected}
    {@const stopAllowed =
      row.taskId && app.status === 'ready' && (row.status === 'running' || row.status === 'paused')}
    {@const showDetails = detailsFor === row.key}
    {@const showActivity = activityFor === row.key}
    {@const extra = info(row)}
    {@const roleLabel = role(row)}
    <div class="bar">
      <button class="back" onclick={() => show()} title={backLabel} aria-label={backLabel}>
        <ChevronLeft size={17} />
      </button>
      <h3 title={name(row)}>{name(row)}</h3>
      {#if stopAllowed && row.taskId}
        <StopAction
          id={row.taskId}
          {active}
          {stopping}
          kind="stop"
          question={t('停止此子代理？', 'Stop this subagent?')}
          onstop={() => stop(row)}
        />
      {/if}
    </div>
    {#key row.key}
      <div class="scroll detail" use:keepScroll={row.key}>
        <div class="meta">
          {#if row.status !== 'completed'}
            <span class="status">{@render statusIcon(row)}</span>
          {/if}
          {#if roleLabel}<span class="role ellipsis" title={roleLabel}>{roleLabel}</span>{/if}
          <TaskMetrics task={row} />
          {#if prompt || extra || parent}
            <button
              class="info side-row"
              aria-expanded={showDetails}
              onclick={() => (detailsFor = showDetails ? '' : row.key)}
            >
              {t('详情', 'Details')}<span class="side-chevron"><ChevronRight size={13} /></span>
            </button>
          {/if}
        </div>
        {#if showDetails}
          <div class="additional" transition:disclose>
            {#if parent}
              <button
                class="parent"
                onclick={() => show(parent?.key)}
                title={t('上级代理', 'Parent agent')}
              >
                <ArrowUp size={13} /><span class="ellipsis">{name(parent)}</span>
              </button>
            {/if}
            {#if extra}<div class="small">{extra}</div>{/if}
            {#if prompt}<div class="prompt">{prompt}</div>{/if}
          </div>
        {/if}
        {#if answer}
          <div class="answer">
            <span class="copy"><Copy text={answer} lang={app.lang} /></span>
            <Markdown text={answer} lang={app.lang} />
          </div>
          {#if activity.length}
            <div class="actions">
              <button
                class="disclosure side-row"
                aria-expanded={showActivity}
                onclick={() => (activityFor = showActivity ? '' : row.key)}
              >
                <History size={14} />{t('活动记录', 'Activity')}{#if calls(row)}<span>·</span>{calls(
                    row,
                  )}{/if}
                <span class="side-chevron"><ChevronRight size={13} /></span>
              </button>
            </div>
          {/if}
        {/if}
        {#if selectedProgress}
          <p class="progress">{selectedProgress}</p>
        {/if}
        {#if activity.length}
          {#if !answer || showActivity}
            <div class="activity" transition:disclose>
              {#if logs?.truncated}
                <p class="hint">
                  {t('此处展示最近 8 MiB 的记录。', 'Showing the most recent 8 MiB of activity.')}
                </p>
              {/if}
              <Timeline
                embedded
                events={activity}
                lang={app.lang}
                cwd={app.cwd}
                busy={row.status === 'running'}
              />
            </div>
          {/if}
        {:else if !answer && !selectedProgress}
          <p class="hint">
            {loading
              ? t('正在读取记录…', 'Loading activity…')
              : row.status === 'running'
                ? t('等待子代理返回消息…', 'Waiting for the first update…')
                : t('此子代理没有可显示的消息。', 'No messages available for this subagent.')}
          </p>
        {/if}
        {@render retry()}
      </div>
    {/key}
  {:else if workflow}
    <div class="bar">
      <button class="back" onclick={() => show()} aria-label={backLabel}>
        <ChevronLeft size={17} />
      </button>
      {t('暂无可显示的记录', 'No activity available')}
    </div>
  {:else}
    <div class="scroll entries" use:keepScroll={'list'}>
      {#each groups as group (group.history)}
        <section class:past={group.history}>
          {#if group.history}
            <button
              class="heading side-row"
              aria-expanded={historyOpen}
              onclick={() => (showHistory = !historyOpen)}
            >
              <span class="side-chevron"><ChevronRight size={13} /></span>{group.title}
              <span>{group.entries.length}</span>
            </button>
          {:else}
            <h4 class="heading">{group.title}<span>{group.entries.length}</span></h4>
          {/if}
          {#each group.history && !historyOpen ? [] : group.entries as { row, depth } (row.key)}
            {@const label = name(row)}
            {@const line = subtitle(row)}
            <button
              class="agent side-row"
              transition:disclose
              style:--depth={Math.min(depth, 3)}
              title={[label, line, calls(row)].filter(Boolean).join(' · ')}
              aria-label={[label, status(row), line].filter(Boolean).join(' · ')}
              onclick={() => show(row.key)}
            >
              <span class="description">
                <span class="identity">
                  <span class="title">{label}</span><TaskMetrics task={row} />
                </span>
                {#if line}<span class="sub ellipsis">{line}</span>{/if}
              </span>
              {@render statusIcon(row)}
              <span class="side-chevron inspect"><ChevronRight size={13} /></span>
            </button>
          {/each}
        </section>
      {:else}
        <div class="empty">
          <UsersRound size={22} />
          {listIssue
            ? t('无法读取子代理记录', 'Cannot read subagent history')
            : t('当前会话还没有子代理', 'No subagents in this session')}
        </div>
      {/each}
      {@render retry()}
    </div>
  {/if}
</div>

<style>
  .agents {
    flex: 1;
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    color: var(--ink);
    font: var(--ui-font);
    --pad: max(20px, (100% - var(--width)) / 2 + 8px);
  }
  .scroll {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    scrollbar-gutter: stable;
    overscroll-behavior: contain;
  }
  .agents button {
    color: var(--muted);
    font-size: 12px;
    line-height: 20px;
    gap: 5px;
  }
  .agents button:enabled:is(:hover, :focus-visible) {
    color: var(--ink);
    background: var(--hover);
  }
  .entries {
    padding: 16px max(12px, (100% - var(--width)) / 2) 24px;
  }
  section + .past {
    margin-top: 16px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }
  .heading {
    margin: 0 0 4px;
    display: flex;
    align-items: center;
    width: 100%;
    padding: 4px 8px;
    color: var(--muted);
    font-size: 12px;
    font-weight: var(--heading-weight);
  }
  .heading span:last-child {
    margin-left: auto;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .agents .agent {
    display: flex;
    width: 100%;
    padding: 7px 8px;
    padding-inline-start: calc(8px + 22px * var(--depth));
    gap: 8px;
    align-items: start;
    text-align: start;
  }
  .description {
    flex: 1;
    display: grid;
    gap: 1px;
    min-width: 0;
  }
  .title,
  h3 {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: normal;
    text-wrap: pretty;
    color: var(--ink);
    font: var(--ui-font);
  }
  .past .agent:not(:hover, :focus-visible) .title {
    color: var(--muted);
  }
  .status,
  .meta,
  .bar {
    display: flex;
    align-items: center;
  }
  .identity {
    display: flex;
    align-items: baseline;
    gap: 8px;
    justify-content: space-between;
  }
  .identity .title {
    min-width: 0;
  }
  .meta {
    flex-wrap: wrap;
  }
  .sub {
    font-size: 12px;
    line-height: 18px;
    color: var(--muted);
  }
  .bar {
    flex-wrap: wrap;
    gap: 4px;
    padding: 16px var(--pad) 2px calc(var(--pad) - 6px);
    align-items: flex-start;
  }
  .bar h3 {
    flex: 1;
    min-width: 0;
    font-size: 14px;
    font-weight: var(--heading-weight);
    line-height: 22px;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }
  .bar .back {
    width: 24px;
    height: 22px;
    flex: none;
  }
  .retry,
  .parent {
    padding: 3px 7px;
  }
  .detail {
    padding: 0 var(--pad) 24px;
    overflow-wrap: anywhere;
    user-select: text;
    --body: 400 13px/20px var(--sans);
  }
  .meta {
    gap: 8px;
    color: var(--muted);
    font-size: 12px;
    padding: 0 0 10px 22px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--line);
  }
  .meta:empty {
    display: none;
  }
  .role {
    min-width: 0;
  }
  .status {
    gap: 5px;
    flex: none;
  }
  .meta .info {
    margin-left: auto;
    margin-right: -5px;
    padding: 1px 5px;
    gap: 2px;
  }
  .meta .info[aria-expanded='true'],
  .disclosure[aria-expanded='true'] {
    background: var(--hover);
    color: var(--ink);
  }
  .additional {
    margin: 0 0 14px 22px;
  }
  .small,
  .prompt {
    color: var(--muted);
    font-size: 12px;
    line-height: 18px;
  }
  .prompt {
    white-space: pre-wrap;
    font-size: 13px;
    line-height: 20px;
  }
  .small + .prompt {
    margin-top: 6px;
  }
  .parent {
    max-width: 100%;
    margin-left: -7px;
  }
  .answer:hover .copy,
  .copy:has(:global(:focus-visible)) {
    opacity: 1;
    pointer-events: auto;
  }
  .copy {
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.13s;
    padding-right: 3px;
    position: absolute;
    left: -29px;
    top: -2px;
  }
  .answer {
    position: relative;
    margin-left: 22px;
    min-width: 0;
  }
  .actions {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    margin: 10px 0 0 -6px;
  }
  .disclosure {
    padding: 4px 6px;
    gap: 6px;
  }
  .activity {
    margin-top: 12px;
  }
  .activity .hint {
    margin-block: 0 12px;
  }
  .activity :global(.timeline.embedded) {
    --body: 400 13px/20px var(--sans);
    padding-left: 22px;
  }
  .progress,
  .hint {
    margin: 10px 0 10px 22px;
    color: var(--muted);
    line-height: 20px;
  }
  .retry {
    margin: 8px auto;
    display: flex;
  }
  .empty {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 9px;
    flex-direction: column;
    color: var(--muted);
    height: 100%;
  }
</style>
