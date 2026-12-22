<script lang="ts">
  import { ChevronDown } from 'lucide-svelte'
  import { ActivityList, categories, type Activity, type Category } from './activity'
  import BackgroundCommandIcon from './BackgroundCommandIcon.svelte'
  import RollingText from './fold/RollingText.svelte'
  import TaskMetrics from './TaskMetrics.svelte'
  import { cubicOut, sineInOut } from 'svelte/easing'
  import { fade, slide } from 'svelte/transition'
  import { ui, t } from './session.svelte'
  import { icons, labels } from './sideTabs'
  const app = $derived(ui.app)
  const names = $derived({ ...labels(), commands: t('后台命令', 'Background commands') })
  const rowNames = $derived({
    agents: t('子代理', 'Subagent'),
    workflows: t('工作流', 'Workflow'),
    tasks: t('任务', 'Task'),
    monitor: t('监控', 'Monitor'),
    commands: t('后台命令', 'Background command'),
  })
  const symbols = { ...icons, commands: BackgroundCommandIcon }
  const compactNames = {
    agents: 'Agents',
    workflows: 'Flows',
    tasks: 'Tasks',
    commands: 'Shell',
    monitor: 'Monitor',
    question: 'Chat',
  }
  const barId = $props.id()
  const list = new ActivityList()
  let rows = $state.raw<readonly Activity[]>([])
  let expanded = $state<Category>()
  let details = $state<HTMLDivElement>()
  let wake = $state(0)
  $effect(() => {
    void wake
    const delay = list.update(app.background, performance.now())
    rows = list.rows
    if (delay) {
      const timer = window.setTimeout(() => wake++, delay)
      return () => clearTimeout(timer)
    }
  })
  const groups = $derived(
    categories
      .map((id) => ({ id, items: rows.filter((item) => item.category === id) }))
      .filter((group) => group.items.length),
  )
  const active = $derived(groups.find((group) => group.id === expanded))
  const lang = $derived(app.lang)
  $effect.pre(() => {
    // A later run of the same category starts collapsed.
    if (expanded && !active) expanded = undefined
  })
  function toggle(id: Category) {
    if (details && id !== expanded) details.scrollTop = 0
    expanded = expanded === id ? undefined : id
  }

  function duration() {
    return document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260
  }
  // A fractional track follows its contents, including a live list changing
  // size mid-transition. No cached pixel height to jump to on interruption.
  function unfold(node: HTMLElement) {
    return {
      duration: duration(),
      // Rows also leave in batches. Ease both ends so their combined height
      // doesn't jump on the first frame of a removal or a reversal.
      easing: node.classList.contains('slot') ? sineInOut : cubicOut,
      css: (t: number) => 'grid-template-rows:' + t + 'fr; opacity:' + t,
    }
  }
  function segment(node: HTMLElement) {
    const layout = slide(node, { axis: 'x', duration: duration(), easing: cubicOut })
    return { ...layout, css: (t: number, u: number) => layout.css!(t, u) + ';opacity:' + t }
  }

  function metrics(item: Activity) {
    if (item.target) return app.tasks[item.target]
    if (item.category === 'question') return { started: app.sideStarted }
    if (item.checklistId) return app.checklist.find((i) => i.id === item.checklistId)
  }
  function open({ category, target, checklistId }: Activity) {
    if (category === 'agents') app.openAgent(target)
    else if (category === 'workflows') {
      // Resumed runs can be keyed by their original tool invocation.
      const run = app.workflows.find((r) => r.taskId === target)
      app.openWorkflow(run?.key ?? target)
    } else if (category === 'question') app.side = 'question'
    else app.openTasks(category, target, checklistId)
  }
</script>

{#if rows.length}
  <div
    class="activity-bar"
    transition:unfold
    role="group"
    aria-label={t('会话状态', 'Session activity')}
  >
    <div class="activity-content">
      <div class="categories" class:compact={lang === 'en'}>
        {#each groups as { id, items } (id)}
          <button
            class="fold-toggle"
            type="button"
            data-category={id}
            transition:segment
            aria-label={names[id] + ' ' + items.length}
            aria-expanded={id === expanded}
            aria-controls={id === expanded ? barId : undefined}
            title={names[id] + ' ' + items.length}
            onclick={() => toggle(id)}
          >
            <span class="category">
              <span>{names[id]}</span>
              {#if lang === 'en'}<span class="short">{compactNames[id]}</span>{/if}
            </span>
            <span class="count">
              <RollingText {lang} label={String(items.length)} id={items.length} />
            </span>
            <span class="arrow"><ChevronDown size={13} /></span>
          </button>
        {/each}
      </div>
      {#if active}
        <div class="disclosure" transition:unfold>
          <div class="clip">
            <div class="activity-details" bind:this={details} id={barId}>
              <div class="group" role="group" aria-label={names[active.id]}>
                {#key active.id}
                  {@const Icon = symbols[active.id]}
                  <span
                    class="symbol"
                    aria-hidden="true"
                    transition:fade={{ duration: duration() / 2, easing: cubicOut }}
                  >
                    <Icon size={15} />
                  </span>
                {/key}
                {#each active.items as item, index (item.key)}
                  {@const id = item.category}
                  {@const fallback =
                    id === 'question' ? t('正在回答', 'Answering') : rowNames[id] + ' ' + (index + 1)}
                  {@const label = [fallback, item.name, item.detail].filter(Boolean).join(' · ')}
                  {@const task = metrics(item)}
                  {@const text = item.detail || (item.name ? '' : fallback)}
                  <div class="slot" transition:unfold>
                    <div class="clip">
                      <button
                        type="button"
                        class="entry"
                        data-side={id}
                        aria-label={label}
                        title={label}
                        onclick={() => open(item)}
                      >
                        {#if item.name}
                          <span class="agent-name" transition:segment>
                            <RollingText {lang} id={item.name} label={item.name} />
                          </span>
                        {/if}
                        {#if text}
                          <span class="detail" transition:segment>
                            <RollingText {lang} id={text} label={text} />
                          </span>
                        {/if}
                        <TaskMetrics {task} />
                      </button>
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          </div>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .activity-bar,
  .disclosure,
  .slot {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 1fr;
  }
  .activity-bar {
    margin: 0 -7px;
    --quiet: color-mix(in srgb, var(--subtle) 76%, var(--bg));
    --metrics-color: currentColor;
    --roll-height: 20px;
    color: var(--quiet);
    font: 400 12.5px/20px var(--sans);
    font-variant-numeric: tabular-nums;
  }
  .activity-content,
  .clip {
    min-height: 0;
    overflow: clip;
  }
  .activity-content::after {
    display: block;
    content: '';
    height: var(--activity-inset, 28px);
  }
  .activity-details {
    max-height: min(32vh, 240px);
    overflow: hidden auto;
    overflow-anchor: none;
    scrollbar-gutter: stable;
  }
  .group {
    position: relative;
  }
  /* The icon stays in the first slot, but must not give an entering
     or departing first row a minimum height. */
  .symbol {
    position: absolute;
    z-index: 1;
    pointer-events: none;
    top: 2px;
    left: 7px;
    display: grid;
    place-items: center;
    width: 16px;
    height: 20px;
  }
  .fold-toggle,
  .entry {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    min-width: 0;
    max-width: 100%;
    padding: 2px 7px;
    text-align: start;
    overflow: hidden;
    color: inherit;
    border-radius: 7px;
    transition:
      color 155ms var(--ease-out),
      background-color 155ms var(--ease-out);
  }
  .entry {
    width: fit-content;
    padding-left: 30px;
    gap: 6px;
  }
  .categories,
  .detail {
    display: flex;
    align-items: center;
    min-width: 0;
    overflow: hidden;
  }
  .categories {
    padding-left: 3px;
  }
  .categories button.fold-toggle {
    position: relative;
    /* Match the gap before the separator to the next label's inset. */
    gap: 4px;
    padding-inline: 4px 0;
  }
  .category {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    flex: none;
  }
  /* The separator and chevron use the same slot so the adjacent
     category stays under the pointer throughout a switch. */
  .categories button.fold-toggle > .arrow,
  .categories button:not(:last-child)::after {
    width: 13px;
    height: 20px;
  }
  .categories button:not(:last-child)::after {
    content: '·';
    position: absolute;
    right: 0;
    text-align: center;
    transition: opacity 130ms var(--ease-out);
  }
  .categories button:is(:hover, :focus-visible, [aria-expanded='true'])::after {
    opacity: 0;
  }
  @media (hover: none) {
    .categories button::after {
      display: none;
    }
  }
  .agent-name {
    min-width: 0;
    font-weight: 500;
  }
  .agent-name:has(+ .detail) {
    flex: none;
    max-width: 43%;
  }
  .activity-bar .entry :global(.task-metrics:not(:first-child))::before,
  .agent-name + .detail::before {
    content: '·';
  }
  .agent-name + .detail::before {
    margin-inline-end: 6px;
  }
  .activity-bar button.fold-toggle[aria-expanded='true'] {
    color: var(--muted);
  }
  .activity-bar button:is(:hover, :focus-visible) {
    color: var(--ink);
    background: var(--hover);
  }
  .activity-bar button:focus-visible {
    outline: 1px solid var(--muted);
    outline-offset: -1px;
  }
  .short {
    display: none;
  }
  @container (width < 580px) {
    .compact .category > :first-child {
      display: none;
    }
    .compact .short {
      display: inline;
    }
    .entry {
      gap: 4px;
    }
    .entry :global(.token-unit) {
      display: none;
    }
  }
</style>
