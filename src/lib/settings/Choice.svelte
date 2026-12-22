<script lang="ts">
  import { Check, ChevronDown } from 'lucide-svelte'
  import { surface } from '../motion'
  let {
    label,
    value,
    options,
    disabled = false,
    choose,
  }: {
    label: string
    value: string
    options: string[][]
    disabled?: boolean
    choose: (next: string) => void
  } = $props()

  const listId = $props.id()
  const selected = $derived(options.findIndex(([key]) => key === value))
  let trigger: HTMLButtonElement
  let expanded = $state(false)
  let active = $state(0)

  function close() {
    expanded = false
  }
  function toggle() {
    if (disabled) return
    active = Math.max(0, selected)
    expanded = !expanded
  }
  function commit(key: string) {
    if (!expanded || disabled) return
    close()
    if (key !== value) choose(key)
  }

  // The trigger owns keyboard focus. Arrow keys only preview an item; a
  // preference isn't written to disk until the user confirms the selection.
  function keydown(event: KeyboardEvent) {
    if (disabled || event.isComposing || event.defaultPrevented) return
    const { key } = event
    if (key === 'Tab') return close()
    if (key === 'Escape' && expanded) close()
    else if (key === 'Enter' || key === ' ') {
      if (!event.repeat) expanded ? commit(options[active][0]) : toggle()
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
      if (!expanded) toggle()
      if (key === 'Home') active = 0
      else if (key === 'End') active = options.length - 1
      else active = Math.min(options.length - 1, Math.max(0, active + (key === 'ArrowDown' ? 1 : -1)))
      document.getElementById(listId + '-' + active)?.scrollIntoView({ block: 'nearest' })
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  // Use the same top layer as context menus, outside the scrolling settings pane.
  function position(list: HTMLElement) {
    if (typeof list.showPopover === 'function') {
      list.popover = 'manual'
      list.showPopover()
    }
    const rect = trigger.getBoundingClientRect()
    const margin = 7
    const gap = 4
    const below = innerHeight - rect.bottom - margin - gap
    const above = rect.top - margin - gap
    const flip = list.offsetHeight > below && above > below
    list.style.maxHeight = (flip ? above : below) + 'px'
    list.style.top = (flip ? rect.top - gap - list.offsetHeight : rect.bottom + gap) + 'px'
    list.style.left =
      Math.max(margin, Math.min(rect.right, innerWidth - margin) - list.offsetWidth) + 'px'
    list.style.transformOrigin = flip ? 'right bottom' : 'right top'
    list.children[active]?.scrollIntoView({ block: 'nearest' })

    const outside = (event: Event) => {
      const target = event.target as Node
      if (!trigger.contains(target) && !list.contains(target)) close()
    }
    const controller = new AbortController()
    const capture = { capture: true, signal: controller.signal }
    document.addEventListener('pointerdown', outside, capture)
    document.addEventListener('focusin', outside, capture)
    document.addEventListener('scroll', outside, capture)
    window.addEventListener('blur', close, { signal: controller.signal })
    window.addEventListener('resize', close, { signal: controller.signal })
    return { destroy: () => controller.abort() }
  }
</script>

<button
  class="choice"
  type="button"
  bind:this={trigger}
  role="combobox"
  aria-label={label}
  aria-haspopup="listbox"
  aria-expanded={expanded}
  aria-controls={expanded ? listId : undefined}
  aria-activedescendant={expanded ? listId + '-' + active : undefined}
  aria-disabled={disabled}
  {value}
  onkeydown={keydown}
  onclick={toggle}
>
  <span class="ellipsis">{options[selected]?.[1]}</span>
  <ChevronDown size={14} />
</button>
{#if expanded}
  <div
    class="options"
    id={listId}
    role="listbox"
    aria-label={label}
    use:position
    transition:surface={'context'}
  >
    {#each options as [key, text], index (key)}
      <button
        type="button"
        id={listId + '-' + index}
        role="option"
        tabindex="-1"
        class:current={index === active}
        aria-selected={key === value}
        onpointermove={() => (active = index)}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => commit(key)}
      >
        <span class="ellipsis">{text}</span>
        {#if key === value}<Check size={14} />{/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .choice {
    height: 31px;
    padding: 0 9px;
    gap: 6px;
    font: var(--ui-font);
    max-width: 100%;
    min-width: 0;
    flex: none;
  }
  .choice[aria-expanded='true'] {
    background: var(--hover);
  }
  .choice[aria-disabled='true'] {
    cursor: default;
    background: transparent;
  }
  .choice :global(svg) {
    color: var(--muted);
  }
  .options {
    position: fixed;
    inset: auto;
    margin: 0;
    padding: 4px;
    width: max-content;
    min-width: min(152px, calc(100vw - 14px));
    max-width: calc(100vw - 14px);
    overflow: auto;
    overscroll-behavior: contain;
    font: var(--ui-font);
    border-radius: 12px;
    border: 1px solid var(--line);
    color: var(--ink);
    background: var(--panel);
    box-shadow: var(--menu-shadow);
    z-index: 1000;
  }
  .options button {
    display: flex;
    width: 100%;
    min-height: 31px;
    padding: 5px 9px;
    justify-content: space-between;
    gap: 16px;
    border-radius: 7px;
    background: transparent;
  }
  .options button.current {
    background: var(--hover);
  }
  .options button[aria-selected='false']::after {
    content: '';
    flex: 0 0 14px;
  }
</style>
