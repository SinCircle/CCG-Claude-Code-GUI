<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Check, ChevronDown } from 'lucide-svelte'
  import { surface } from '../motion'
  import { anchorMenu } from '../anchorMenu'
  let {
    label,
    value,
    options,
    leading,
    divider,
    iconOnly = false,
    disabled = false,
    choose,
  }: {
    label: string
    value: string
    options: string[][]
    leading?: Snippet<[string, boolean]>
    divider?: number
    iconOnly?: boolean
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
    if (key !== value || iconOnly) choose(key)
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

  function position(list: HTMLElement) {
    const menu = anchorMenu(list, trigger, close)
    list.children[active]?.scrollIntoView({ block: 'nearest' })
    return menu
  }
</script>

<button
  class="choice"
  class:icon-only={iconOnly}
  title={iconOnly ? label : undefined}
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
  {@render leading?.(value, false)}
  {#if !iconOnly}<span class="ellipsis">{options[selected]?.[1]}</span>{/if}
  <ChevronDown size={14} />
</button>
{#if expanded}
  <div
    class="options"
    class:illustrated={!!leading}
    class:described={options.some((option) => option[2])}
    id={listId}
    role="listbox"
    aria-label={label}
    use:position
    transition:surface={'context'}
  >
    {#each options as [key, text, description], index (key)}
      <button
        type="button"
        id={listId + '-' + index}
        role="option"
        aria-label={description ? text : undefined}
        aria-describedby={description ? listId + '-hint-' + index : undefined}
        tabindex="-1"
        class:current={index === active}
        class:divider={index === divider}
        aria-selected={key === value}
        onpointermove={() => (active = index)}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => commit(key)}
      >
        {@render leading?.(key, index === active)}
        {#if description}
          <span class="option-copy">
            <span class="ellipsis">{text}</span>
            <span class="hint" id={listId + '-hint-' + index}>{description}</span>
          </span>
        {:else}
          <span class="ellipsis">{text}</span>
        {/if}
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
  .choice.icon-only {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    padding: 0;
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
  .illustrated {
    min-width: min(200px, calc(100vw - 14px));
    max-width: min(300px, calc(100vw - 14px));
  }
  .illustrated button {
    gap: 9px;
    min-height: 35px;
  }
  .illustrated .ellipsis {
    flex: 1;
    text-align: start;
  }
  .options .divider {
    position: relative;
    margin-top: 9px;
  }
  .divider::before {
    content: '';
    position: absolute;
    inset: -5px 8px auto;
    height: 1px;
    background: var(--line);
  }
  .options button[aria-selected='false']::after {
    content: '';
    flex: 0 0 14px;
  }
  .options.described {
    max-width: min(336px, calc(100vw - 14px));
  }
  .described button {
    align-items: flex-start;
    text-align: left;
    gap: 12px;
    padding: 6px 10px;
  }
  .option-copy {
    display: grid;
    min-width: 0;
    gap: 1px;
    font-weight: 500;
  }
  .hint {
    font: var(--meta-font);
    color: var(--muted);
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .described :global(svg) {
    margin-top: 3px;
    flex: none;
  }
</style>
