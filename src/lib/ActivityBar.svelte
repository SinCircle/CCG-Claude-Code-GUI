<script lang="ts">
  import { ChevronDown } from 'lucide-svelte'
  import { ActivityList, activityDetail, categories, type Activity, type LiveCaption } from './activity'
  import BackgroundCommandIcon from './BackgroundCommandIcon.svelte'
  import RollingText from './fold/RollingText.svelte'
  import TaskMetrics from './TaskMetrics.svelte'
  import { cubicOut } from 'svelte/easing'
  import { slide } from 'svelte/transition'
  import { ui, t } from './session.svelte'
  import { icons, labels } from './sideTabs'
  let { current }: { current?: LiveCaption } = $props()
  const app = $derived(ui.app)
  const names = $derived({ ...labels(), commands: t('后台命令', 'Background commands') })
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
  let expanded = $state(false)
  let wake = $state(0)
  $effect(() => {
    void wake
    const delay = list.update(app.background, performance.now())
    rows = list.rows
    if (!rows.length) expanded = false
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
  const summary = $derived(groups.map(({ id, items }) => names[id] + ' ' + items.length).join(' · '))
  const lang = $derived(app.lang)
  const collapse = $derived(t('收起活动', 'Collapse activities'))
  function reveal(node: HTMLElement, axis: 'x' | 'y' = 'y', { direction }: { direction: string }) {
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return { duration: 0 }
    // Horizontal changes are local to the added/removed segment. The other
    // labels stay mounted and keep their own width and animation state.
    const layout = slide(node, { axis, duration: 260, easing: cubicOut })
    // Opening the whole list should reveal it from the summary edge. Only
    // individual live updates roll through the row they replace.
    const offset = direction === 'both' ? 0 : direction === 'out' ? -20 : 20
    return {
      ...layout,
      css: (t: number, u: number) =>
        layout.css!(t, u) + ';opacity:' + t + ';translate:0 ' + offset * u + 'px',
    }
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

{#snippet categoryList()}
  <span class="categories" class:compact={lang === 'en'}>
    {#each groups as group (group.id)}
      <span class="category-item" in:reveal={'x'} out:reveal={'x'}>
        <span class="category">
          <span>{names[group.id]}</span>
          {#if lang === 'en'}<span class="short">{compactNames[group.id]}</span>{/if}
        </span>
        <span class="count">
          <RollingText {lang} label={String(group.items.length)} id={group.items.length} />
        </span>
      </span>
    {/each}
  </span>
{/snippet}

{#if rows.length}
  <div
    class="activity-bar"
    in:reveal={'y'}
    out:reveal={'y'}
    role="group"
    aria-label={t('会话状态', 'Session activity')}
  >
    <button
      type="button"
      class="fold-toggle"
      aria-expanded={expanded}
      aria-controls={expanded ? barId : undefined}
      aria-label={expanded ? collapse + ' · ' + summary : summary}
      title={expanded ? collapse : summary}
      onclick={() => (expanded = !expanded)}
    >
      {@render categoryList()}
      <span class="arrow"><ChevronDown size={13} /></span>
    </button>
    {#if expanded}
      <div class="activity-details" id={barId} transition:reveal={'y'}>
        {#each groups as { id, items } (id)}
          {@const Icon = symbols[id]}
          {@const first = barId + '-' + id}
          <div class="group" in:reveal={'y'} out:reveal={'y'} role="group" aria-label={names[id]}>
            <label class="prefix" for={first} title={names[id]}>
              <span class="symbol" aria-hidden="true"><Icon size={15} /></span>
            </label>
            {#each items as item, index (item.key)}
              {@const detail = activityDetail(item, current)}
              {@const label = [names[id] + ' ' + (index + 1), item.name, item.detail]
                .filter(Boolean)
                .join(' · ')}
              {@const task = metrics(item)}
              {@const text =
                detail ||
                (!item.name
                  ? item.detail
                    ? t('当前命令', 'Current command')
                    : id === 'question'
                      ? t('正在回答', 'Answering')
                      : t('等待更新', 'Waiting for an update')
                  : '')}
              <button
                type="button"
                id={index === 0 ? first : undefined}
                class="entry"
                in:reveal={'y'}
                out:reveal={'y'}
                data-side={id}
                aria-label={label}
                title={label}
                onclick={() => open(item)}
              >
                {#if item.name}
                  <span class="agent-name" in:reveal={'x'} out:reveal={'x'}>
                    <RollingText {lang} id={item.name} label={item.name} />
                  </span>
                {/if}
                {#if text}
                  <span class="detail" in:reveal={'x'} out:reveal={'x'}>
                    <RollingText {lang} id={text} label={text} />
                  </span>
                {/if}
                <TaskMetrics {task} />
              </button>
            {/each}
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  .activity-bar {
    margin: 0 -7px;
    padding-bottom: var(--activity-inset, 28px);
    --quiet: color-mix(in srgb, var(--subtle) 76%, var(--bg));
    --metrics-color: currentColor;
    --roll-height: 20px;
    color: var(--quiet);
    font: 400 12.5px/20px var(--sans);
    font-variant-numeric: tabular-nums;
  }
  .activity-details {
    /* Keep the summary visible when a long checklist opens at the bottom. */
    max-height: min(32vh, 240px);
    overflow: hidden auto;
    scrollbar-gutter: stable;
  }
  .group {
    display: grid;
    grid-template-columns: minmax(0, max-content) minmax(0, 1fr);
    align-items: start;
    justify-items: start;
  }
  .prefix {
    grid-area: 1 / 1;
  }
  .entry {
    grid-column: 2;
    min-width: 0;
    text-align: start;
    overflow: hidden;
  }
  .fold-toggle,
  .prefix,
  .entry {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 6px;
    max-width: 100%;
    padding: 2px 7px;
    color: inherit;
    cursor: pointer;
    border-radius: 7px;
    transition:
      color 155ms var(--ease-out),
      background-color 155ms var(--ease-out);
  }
  .categories,
  .category-item,
  .detail {
    display: flex;
    align-items: center;
    min-width: 0;
    overflow: hidden;
  }
  .category-item {
    gap: 5px;
  }
  .category {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    flex: none;
  }
  .category-item + .category-item::before {
    content: '·';
    flex: none;
    margin-inline-start: 5px;
  }
  .symbol {
    display: grid;
    place-items: center;
    width: 16px;
    height: 20px;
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
  label.prefix {
    border-radius: 7px 0 0 7px;
    padding-right: 0;
  }
  label.prefix + .entry {
    border-radius: 0 7px 7px 0;
  }
  .activity-bar button.fold-toggle:not(:hover, :focus-visible) {
    color: inherit;
  }
  .activity-bar button:is(:hover, :focus-visible),
  label.prefix:hover,
  label.prefix:hover + .entry,
  label.prefix:has(+ .entry:is(:hover, :focus-visible)) {
    color: var(--ink);
    background: var(--hover);
  }
  button.fold-toggle > .arrow {
    height: 20px;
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
    .category-item,
    .entry {
      gap: 4px;
    }
    .entry :global(.token-unit) {
      display: none;
    }
  }
</style>
