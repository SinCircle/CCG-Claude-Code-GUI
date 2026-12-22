<script module lang="ts">
  import {
    Ban,
    Check,
    Circle,
    History,
    LoaderCircle,
    Pause,
    RotateCcw,
    SkipForward,
    TriangleAlert,
  } from 'lucide-svelte'
  import type { Lang } from './claude'
  import type { RunState } from './taskState'

  const states = {
    running: { icon: LoaderCircle, zh: '运行中', en: 'Running' },
    paused: { icon: Pause, zh: '已暂停', en: 'Paused' },
    stopped: { icon: Ban, zh: '已终止', en: 'Stopped' },
    completed: { icon: Check, zh: '已完成', en: 'Completed' },
    failed: { icon: TriangleAlert, zh: '出错', en: 'Failed' },
    queued: { icon: Circle, zh: '排队中', en: 'Queued' },
    cached: { icon: RotateCcw, zh: '已复用', en: 'Cached' },
    skipped: { icon: SkipForward, zh: '已跳过', en: 'Skipped' },
    history: { icon: History, zh: '历史记录', en: 'History' },
  } satisfies Record<RunState, { icon: typeof Check; zh: string; en: string }>

  export function runLabel(state: RunState, lang: Lang) {
    return states[state][lang]
  }
</script>

<script lang="ts">
  import { ui } from './session.svelte'

  let { state, label }: { state: RunState; label?: string } = $props()
  const Icon = $derived(states[state].icon)
  const title = $derived(label ?? runLabel(state, ui.app.lang))

  // Keep all visible spinners in phase, even after restoring a hidden panel.
  function align(node: HTMLElement) {
    if (state !== 'running') return
    for (const animation of node.getAnimations({ subtree: true })) {
      if (
        animation instanceof CSSAnimation &&
        animation.animationName === 'spin' &&
        animation.startTime !== 0
      )
        animation.startTime = 0
    }
  }
</script>

<span
  class="run-icon"
  data-state={state}
  role="img"
  aria-label={title}
  {title}
  use:align
  onanimationstart={(event) => align(event.currentTarget)}
>
  <Icon class={state === 'running' ? 'spin' : undefined} size={state === 'running' ? 14 : 15} />
</span>

<style>
  .run-icon {
    display: inline-grid;
    place-items: center;
    width: 16px;
    height: 20px;
    color: var(--muted);
    flex: none;
    transition: color 150ms var(--ease-out);
  }
</style>
