<script lang="ts">
  import { invoke } from '@tauri-apps/api/core'
  import { tick, untrack } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import { ChevronRight, Workflow } from 'lucide-svelte'
  import { count } from './claude'
  import { disclose } from './motion'
  import { desktop, ui, t } from './session.svelte'
  import { phaseInfo, workerLabel, workerActionKey, type WorkflowView } from './workflows'
  import Agents from './Agents.svelte'
  import AgentSummary from './AgentSummary.svelte'
  import StopAction from './StopAction.svelte'
  import RunIcon from './RunIcon.svelte'
  import TaskMetrics from './TaskMetrics.svelte'
  import { elapsedLabel } from './taskTime'

  const app = $derived(ui.app)
  const runs = $derived(app.workflows)
  const active = $derived(runs.find((r) => r.key === app.workflowId) || runs[0])
  const detail = $derived(!!app.workflowWorker && !!active && active.key === app.workflowId)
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
  function stats(row: WorkflowView) {
    return [
      row.state === 'running' || row.state === 'completed' ? '' : states[row.state],
      row.agents ? row.agents + t(' 个子代理', row.agents === 1 ? ' subagent' : ' subagents') : '',
      row.tools ? row.tools + t(' 次调用', row.tools === 1 ? ' tool call' : ' tool calls') : '',
    ].filter(Boolean)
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
  async function stop(id: string) {
    if (stopping || app.status !== 'ready' || active?.state !== 'running' || active.taskId !== id) return
    stopping = id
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
      {@const task = run.taskId ? app.tasks[run.taskId] : undefined}
      {@const metrics = {
        status: run.state,
        started: task?.started,
        duration_ms: run.duration ?? task?.duration_ms,
        usage: { total_tokens: run.tokens },
      }}
      <section>
        <div class="heading" class:selected={expanded && runs.length > 1}>
          <button
            class="run side-row"
            aria-expanded={expanded}
            title={title(run)}
            aria-label={title(run) + ' · ' + states[run.state]}
            onclick={() => toggleRun(run)}
          >
            <span class="side-chevron"><ChevronRight size={13} /></span>
            <span class="run-title">
              <span class="name">{title(run)}</span>
              {#if !expanded && (run.state === 'running' || run.state === 'paused')}
                <TaskMetrics task={metrics} />
              {/if}
            </span>
            {#if run.state === 'running'}
              <RunIcon state="running" label={states.running} />
            {:else if !expanded && run.state !== 'completed'}<small>{states[run.state]}</small>{/if}
          </button>
          {#if expanded && run.state === 'running' && run.taskId && app.status === 'ready'}
            <StopAction
              id={run.taskId}
              active={app.side === 'workflows' && !detail}
              {stopping}
              kind="stop-workflow"
              question={t('停止此工作流？', 'Stop this workflow?')}
              onstop={() => stop(run.taskId!)}
            />
          {/if}
        </div>
        {#if expanded}
          <div class="run-details" transition:disclose>
            <div class="stats" data-state={run.state}>
              {#each stats(run) as value}<span>{value}</span>{/each}
              <TaskMetrics task={metrics} />
            </div>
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
                  <span class="side-chevron" class:numbered={phase.index > 0}>
                    {#if info.total}<ChevronRight size={13} />{/if}
                  </span>
                  {#if phase.index > 0}<small class="index">
                      {String(phase.index).padStart(2, '0')}
                    </small>{/if}
                  <span class="ellipsis" title={phase.title || undefined}>
                    {phase.title || t('子代理', 'Subagents')}
                  </span>
                  {#if info.stoppedCount}
                    <small class="stopped">
                      {!info.current && info.stoppedCount === info.total
                        ? states.stopped
                        : info.stoppedCount + t(' 个已停止', ' stopped')}
                    </small>
                  {/if}
                  {#if info.working && !open}
                    <RunIcon state="running" label={states.running} />
                  {/if}
                  {#if info.total}
                    <small class="fraction" title={t('已完成 / 子代理数', 'Completed / subagents')}>
                      {info.done} / {info.total}
                    </small>
                  {/if}
                </button>
                {#if open}
                  <div class="workers" transition:disclose>
                    {#each phase.workers as worker (worker.index)}
                      {@const label =
                        workerLabel(phase.title, worker.name) ||
                        t('子代理 ', 'Subagent ') + worker.index}
                      {@const actionKey = workerActionKey(app.id, run, worker)}
                      {@const previous = actionKey ? descriptions.get(worker.id) : undefined}
                      {@const action = previous?.key === actionKey ? previous.label : ''}
                      {@const summary = action === worker.name || action === label ? '' : action}
                      {@const sample = {
                        status: worker.state,
                        started: worker.started,
                        duration_ms: worker.duration,
                        usage: { total_tokens: worker.tokens || undefined },
                      }}
                      {@const details = [
                        states[worker.state],
                        summary !== states[worker.state] ? summary : '',
                        elapsedLabel({ duration_ms: worker.duration }),
                        worker.tokens != null ? count(worker.tokens) + ' tokens' : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      <button
                        class="worker side-row"
                        disabled={!worker.id}
                        aria-label={label + ' · ' + details}
                        class:running={worker.state === 'running'}
                        title={(worker.name || label) + ' · ' + details}
                        onclick={(e) => inspect(e.currentTarget, worker.id, phaseKey)}
                      >
                        <AgentSummary {label} task={sample} detail={summary}>
                          {#if worker.state !== 'completed'}
                            <RunIcon state={worker.state} label={states[worker.state]} />
                          {/if}
                        </AgentSummary>
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          </div>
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
    min-width: 0;
  }
  .workflows {
    padding: 16px max(12px, (100% - var(--width)) / 2) 24px;
    overflow: auto;
    scrollbar-gutter: stable;
    overscroll-behavior: contain;
    font: var(--ui-font);
    min-height: 0;
    flex: 1;
    font-variant-numeric: tabular-nums;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 9px;
    color: var(--muted);
    height: 100%;
  }
  section + section {
    margin-top: 6px;
  }
  .heading {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    gap: 4px;
    border-radius: 8px;
  }
  .heading.selected {
    background: color-mix(in srgb, var(--hover) 68%, transparent);
  }
  button {
    gap: 8px;
    justify-content: start;
    font-size: 13px;
    line-height: 20px;
    padding: 7px 8px;
    text-align: left;
    color: var(--ink);
    width: 100%;
    min-width: 0;
    border-radius: 7px;
  }
  .run {
    flex: 1;
    align-items: start;
  }
  .name {
    text-overflow: ellipsis;
    overflow: hidden;
    min-width: 0;
  }
  .run[aria-expanded='true'] .name {
    font-weight: var(--heading-weight);
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 20px;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }
  .run-details {
    display: flow-root;
  }
  .stats:empty {
    display: none;
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    column-gap: 14px;
    margin-inline: 30px 8px;
    padding-block: 2px 10px;
    overflow: clip;
    color: var(--muted);
    font-size: 12px;
    line-height: 18px;
    white-space: nowrap;
  }
  .stats > :global(span) {
    position: relative;
  }
  /* Keep separators in the gap so a wrapped line never starts with a dot. */
  .stats > :global(span)::before {
    content: '·';
    position: absolute;
    inset-inline-start: -14px;
    width: 14px;
    text-align: center;
  }
  small {
    color: var(--muted);
    font-size: 12px;
    font-weight: 400;
  }
  .phase {
    margin-inline-start: 22px;
  }
  .phase-title {
    position: relative;
    padding-block: 5px;
    color: var(--muted);
    font-size: 12px;
    font-weight: var(--heading-weight);
  }
  .phase-title.current {
    color: var(--ink);
  }
  .index {
    position: absolute;
    inset-inline-start: 8px;
    width: 14px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  /* A phase number and its disclosure share a column so that the worker
     label is exactly one level deeper, including on narrow panels. */
  .phase-title:not(:enabled:is(:hover, :focus-visible)) .numbered,
  .phase-title:enabled:is(:hover, :focus-visible) .index {
    opacity: 0;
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
    margin: 0 0 6px 44px;
  }
  .worker {
    align-items: flex-start;
    padding-block: 5px;
  }
  .run-title {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 1px;
  }
</style>
