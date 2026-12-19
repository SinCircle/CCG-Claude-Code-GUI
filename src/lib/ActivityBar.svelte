<script lang="ts">
  import { ui, t } from './session.svelte'
  import { icons, labels } from './sideTabs'
  const app = $derived(ui.app)
  const names = $derived(labels())
  const tools = ['agents', 'workflows', 'tasks', 'monitor', 'question'] as const
  type Category = (typeof tools)[number]
  // Brief tasks can start and finish between consecutive CLI batches. Only
  // delay a new indicator, never an updated count or removal.
  let shown = $state.raw(new Set<Category>())
  const present = $derived(tools.filter((id) => app.background[id] > 0))
  const active = $derived(present.filter((id) => shown.has(id)))
  const timers = new Map<Category, number>()
  $effect(() => {
    for (const id of tools) {
      if (!present.includes(id)) {
        window.clearTimeout(timers.get(id))
        timers.delete(id)
        if (shown.has(id)) {
          const next = new Set(shown)
          next.delete(id)
          shown = next
        }
      } else if (!shown.has(id) && !timers.has(id)) {
        timers.set(
          id,
          window.setTimeout(() => {
            timers.delete(id)
            if (app.background[id]) shown = new Set(shown).add(id)
          }, 120),
        )
      }
    }
  })
  $effect(() => () => {
    for (const timer of timers.values()) window.clearTimeout(timer)
  })
</script>

{#if active.length}
  <div class="activity-bar" role="group" aria-label={t('会话状态', 'Session activity')}>
    {#each active as id (id)}
      {@const Icon = icons[id]}
      {@const count = app.background[id]}
      {@const label = names[id] + ' · ' + count}
      <button
        data-side={id}
        class="running"
        aria-label={label}
        aria-pressed={app.side === id}
        title={label}
        onclick={() => {
          if (id === 'agents') app.openAgent()
          else if (id === 'workflows') app.openWorkflow()
          else app.side = id
        }}
      >
        <Icon size={15} />
        <span>{count}</span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .activity-bar {
    display: flex;
    flex: none;
    gap: 2px;
    align-items: center;
    margin-left: auto;
  }
  button {
    height: 26px;
    min-width: 29px;
    padding: 0 5px;
    gap: 3px;
    border-radius: 7px;
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  button:hover,
  button[aria-pressed='true'] {
    color: var(--ink);
    background: color-mix(in srgb, var(--ink) 7%, transparent);
  }
</style>
