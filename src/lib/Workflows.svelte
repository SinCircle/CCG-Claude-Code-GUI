<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { tick, untrack } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import { ChevronRight, Workflow } from 'lucide-svelte'
  import { count } from './claude'
  import { desktop, ui, t } from './session.svelte'
  import { phaseInfo, workerLabel, workerActionKey, type WorkflowView } from './workflows'
  import Agents from './Agents.svelte'
  import RunIcon from './RunIcon.svelte'

  const app = $derived(ui.app)
  const runs = $derived(app.workflows)
  const active = $derived(runs.find((r) => r.key === app.workflowId) || runs[0])
  const detail = $derived(!!app.workflowWorker && !!active && active.key === app.workflowId)
  let confirm = $state('')
  let stopping = $state('')
  let collapsed = $state('')
  const choices = new SvelteMap<string, boolean>()
  let list: HTMLElement
  let body: HTMLElement
  let entry: HTMLButtonElement | undefined
  let scroll = 0
  const states = $derived({
    running: t('运行中', 'Running'),
    history: t('历史记录', 'History'),
    paused: t('已暂停', 'Paused'),
    completed: t('已完成', 'Completed'),
    stopped: t('已停止', 'Stopped'),
    queued: t('等待中', 'Queued'),
    cached: t('已复用', 'Cached'),
    skipped: t('已跳过', 'Skipped'),
  })
  function title(row: WorkflowView) {
    return row.title || row.name || t('工作流', 'Workflow')
  }
  function elapsed(ms?: number) {
    if (!ms) return ''
    const s = Math.ceil(ms / 1000)
    return s < 60 ? s + 's' : Math.floor(s / 60) + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '')
  }
  function stats(row: WorkflowView) {
    return [
      row.state === 'running' || row.state === 'completed' ? '' : states[row.state],
      row.agents ? row.agents + t(' 个子代理', row.agents === 1 ? ' subagent' : ' subagents') : '',
      row.tokens ? count(row.tokens) + ' tokens' : '',
      row.tools ? row.tools + t(' 次工具调用', row.tools === 1 ? ' tool call' : ' tool calls') : '',
      elapsed(row.duration),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const descriptions = new SvelteMap<string, { key: string; label: string }>()
  const visibleCalls = $derived.by(() => {
    if (
      !desktop ||
      app.side !== 'workflows' ||
      detail ||
      active?.state !== 'running' ||
      !active.runId ||
      !app.id ||
      collapsed === active.key
    )
      return []
    return active.phases.flatMap((phase) => {
      if (!(choices.get(active.key + '/' + phase.index) ?? phaseInfo(active, phase).defaultOpen))
        return []
      return phase.workers.flatMap((worker) => {
        const key = workerActionKey(app.id, active, worker)
        return key ? [{ key, id: worker.id, tool: worker.tool, summary: worker.lookupSummary! }] : []
      })
    })
  })
  // Identical progress snapshots should neither interrupt a lookup nor reread the logs.
  const signature = $derived(visibleCalls.map((call) => call.key).join('\n'))
  $effect(() => {
    if (!signature) return
    const calls = untrack(() => visibleCalls)
    const sessionId = app.id
    const workflowRunId = untrack(() => active.runId)
    const missing = untrack(() => {
      const ids = new Set(calls.map((call) => call.id))
      for (const id of descriptions.keys()) if (!ids.has(id)) descriptions.delete(id)
      return calls.filter((call) => descriptions.get(call.id)?.key !== call.key)
    })
    let stale = false
    let timer: number | undefined
    async function load(requests: typeof calls, retry = true) {
      const delayed: typeof calls = []
      for (let i = 0; i < requests.length && !stale; i += 32) {
        const batch = requests.slice(i, i + 32)
        const workers = batch.map(({ id, tool, summary }) => ({ id, tool, summary }))
        const labels = await invoke<Record<string, string>>('workflow_actions', {
          sessionId,
          workflowRunId,
          workers,
        }).catch(() => ({}) as Record<string, string>)
        if (stale) return
        for (const call of batch) {
          const label = labels[call.id]
          if (typeof label === 'string' && label && label !== call.summary && label !== call.tool)
            descriptions.set(call.id, { key: call.key, label })
          // Progress can arrive just before the matching transcript is flushed.
          else if (retry && /^(Bash|PowerShell|Monitor)$/.test(call.tool)) delayed.push(call)
          else descriptions.set(call.id, { key: call.key, label: '' })
        }
      }
      if (delayed.length) timer = window.setTimeout(() => load(delayed, false), 450)
    }
    void load(missing)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  })
  function toggleRun(run: WorkflowView) {
    if (run.key === active.key) collapsed = collapsed === run.key ? '' : run.key
    else {
      collapsed = ''
      app.openWorkflow(run.key)
    }
  }
  function inspect(button: HTMLButtonElement, id: string, phaseKey: string) {
    entry = button
    scroll = list.scrollTop
    choices.set(phaseKey, true)
    app.workflowId = active.key
    app.workflowWorker = id
  }
  $effect(() => {
    if (app.side !== 'workflows') return
    if (detail) {
      void tick().then(() =>
        body?.querySelector<HTMLButtonElement>('.back')?.focus({ preventScroll: true }),
      )
    } else if (entry) {
      const target = entry
      entry = undefined
      void tick().then(() => {
        if (!list || !target.isConnected) return
        list.scrollTop = scroll
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'nearest' })
      })
    }
  })
  $effect(() => {
    if (
      app.side !== 'workflows' ||
      active?.state !== 'running' ||
      active?.taskId !== confirm ||
      detail ||
      collapsed === active?.key
    )
      confirm = ''
  })
  async function stop(id: string) {
    if (stopping || app.status !== 'ready' || active?.state !== 'running' || active.taskId !== id) return
    if (confirm !== id) {
      confirm = id
      return
    }
    stopping = id
    confirm = ''
    try {
      await app.control({ subtype: 'stop_task', task_id: id })
    } catch {
      app.fail(t('无法停止，请检查工作流状态。', 'Unable to stop. Check the workflow status.'))
    } finally {
      stopping = ''
    }
  }
</script>

<div class="workflow-pane" bind:this={body}>
  <div class="workflows" bind:this={list} hidden={detail}>
    {#each runs as run (run.key)}
      {@const expanded = active.key === run.key && collapsed !== run.key}
      <section>
        <div class="heading">
          <button
            class="run side-row"
            aria-expanded={expanded}
            title={title(run)}
            aria-label={title(run) + ' · ' + states[run.state]}
            onclick={() => toggleRun(run)}
          >
            <span class="side-chevron"><ChevronRight size={13} /></span>
            <span class="name">{title(run)}</span>
            {#if run.state === 'running'}
              <RunIcon state="running" label={states.running} />
            {:else if !expanded && run.state !== 'completed'}<small>{states[run.state]}</small>{/if}
          </button>
          {#if expanded && run.state === 'running' && run.taskId && app.status === 'ready'}
            <button class="stop-workflow" onclick={() => stop(run.taskId!)} disabled={!!stopping}>
              {stopping === run.taskId
                ? t('正在停止…', 'Stopping…')
                : confirm === run.taskId
                  ? t('确认停止', 'Confirm stop')
                  : t('停止', 'Stop')}
            </button>
          {/if}
        </div>
        {#if expanded}
          <div class="stats" data-state={run.state}>{stats(run)}</div>
          {#each run.phases as phase (phase.index)}
            {@const info = phaseInfo(run, phase)}
            {@const phaseKey = run.key + '/' + phase.index}
            {@const open = info.total > 0 && (choices.get(phaseKey) ?? info.defaultOpen)}
            <div class="phase">
              <button
                class="phase-title side-row"
                class:current={info.current}
                disabled={!info.total}
                aria-expanded={info.total ? open : undefined}
                onclick={() => choices.set(phaseKey, !open)}
              >
                <span class="side-chevron">
                  {#if info.total}<ChevronRight size={13} />{/if}
                </span>
                {#if phase.index > 0}<small class="index">
                    {String(phase.index).padStart(2, '0')}
                  </small>{/if}
                <span class="ellipsis" title={phase.title || undefined}>
                  {phase.title || t('子代理', 'Subagents')}
                </span>
                {#if info.total}
                  <small class="fraction" title={t('已完成 / 子代理数', 'Completed / subagents')}>
                    {info.done} / {info.total}
                  </small>
                {/if}
                {#if info.current && !open}<RunIcon state="running" label={states.running} />
                {:else if info.stopped}<RunIcon state="stopped" label={states.stopped} />
                {/if}
              </button>
              {#if open}
                <div class="workers">
                  {#each phase.workers as worker (worker.index)}
                    {@const label =
                      workerLabel(phase.title, worker.name) || t('子代理 ', 'Subagent ') + worker.index}
                    {@const actionKey = workerActionKey(app.id, run, worker)}
                    {@const previous = actionKey ? descriptions.get(worker.id) : undefined}
                    {@const action = previous?.key === actionKey ? previous.label : ''}
                    {@const summary = action === worker.name || action === label ? '' : action}
                    <button
                      class="worker side-row"
                      disabled={!worker.id}
                      aria-label={[label, states[worker.state], summary].filter(Boolean).join(' · ')}
                      class:running={worker.state === 'running'}
                      title={[
                        worker.name || label,
                        states[worker.state],
                        elapsed(worker.duration),
                        summary !== states[worker.state] ? summary : '',
                        worker.tokens ? count(worker.tokens) + ' tokens' : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      onclick={(e) => inspect(e.currentTarget, worker.id, phaseKey)}
                    >
                      <span class="worker-title">
                        <span class="label ellipsis">{label}</span>
                        {#if summary}<small class="description ellipsis">{summary}</small>{/if}
                      </span>
                      {#if worker.state !== 'completed'}
                        <RunIcon state={worker.state} label={states[worker.state]} />
                      {/if}
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        {/if}
      </section>
    {:else}
      <div class="empty">
        <Workflow size={20} />{t('本次会话还没有工作流', 'No workflows in this session')}
      </div>
    {/each}
  </div>
  {#if detail}
    {#key active.key + '/' + app.workflowWorker}
      <Agents workflow={active} />
    {/key}
  {/if}
</div>

<style>
  .workflow-pane {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  .workflows {
    padding: 12px 10px 28px;
    overflow: auto;
    scrollbar-gutter: stable;
    font-size: 13px;
    line-height: 1.55;
    min-height: 0;
    flex: 1;
    font-variant-numeric: tabular-nums;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 9px;
    color: var(--muted);
    margin: 24vh 8px 0;
  }
  section + section {
    border-top: 1px solid var(--line);
    margin-top: 10px;
    padding-top: 10px;
  }
  .heading {
    display: flex;
    align-items: start;
    gap: 4px;
  }
  button {
    gap: 8px;
    justify-content: start;
    font-size: 13px;
    line-height: 20px;
    padding: 6px 8px;
    text-align: left;
    color: var(--muted);
    width: 100%;
    min-width: 0;
    border-radius: 7px;
  }
  .run {
    flex: 1;
    align-items: start;
  }
  .name {
    flex: 1;
    text-overflow: ellipsis;
    overflow: hidden;
  }
  .run[aria-expanded='true'] .name {
    font-weight: 560;
    color: var(--ink);
    white-space: normal;
    overflow-wrap: anywhere;
    font-size: 14px;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }
  .stats:empty {
    display: none;
  }
  .stats {
    padding: 0 8px 12px 30px;
    color: var(--muted);
    font-size: 12px;
  }
  small {
    color: var(--muted);
    font-size: 12px;
    font-weight: 400;
  }
  .stop-workflow {
    width: auto;
    margin: 2px 5px 0 0;
    padding: 2px 10px;
    border-radius: 16px;
    border: 1px solid var(--line);
    font-size: 12px;
  }
  .phase {
    margin-inline-start: 18px;
  }
  .phase-title {
    padding-block: 7px;
    color: var(--ink);
    font-weight: 500;
  }
  .phase-title .ellipsis {
    flex: 1;
    text-align: left;
  }
  .phase-title:disabled:not(.current) {
    color: var(--subtle);
    font-weight: 400;
  }
  .phase-title:disabled:not(.current) .index {
    color: inherit;
  }
  .fraction {
    font-variant-numeric: tabular-nums;
  }
  .workers {
    margin: 0 0 6px 38px;
  }
  .worker {
    align-items: flex-start;
    padding-block: 5px;
  }
  .worker-title {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }
  .description {
    line-height: 17px;
  }
  .worker.running .label {
    color: var(--ink);
  }
  .stop-workflow:enabled:is(:hover, :focus-visible) {
    color: var(--ink);
    background: var(--hover);
  }
</style>
