<script lang="ts">
  import { Search, X } from 'lucide-svelte'
  import { t } from '../session.svelte'
  import { surface } from '../motion'
  let {
    label,
    value = $bindable(''),
    submit,
    shortcut,
    onkeydown,
  }: {
    label: string
    value: string
    submit?: () => void
    shortcut?: string
    onkeydown?: (event: KeyboardEvent) => void
  } = $props()
  let input: HTMLInputElement
  export function focus(select = false) {
    input.focus({ preventScroll: true })
    if (select) input.select()
    return document.activeElement === input
  }
  function clear() {
    value = ''
    focus()
  }
  function key(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229) return
    onkeydown?.(e)
    if (e.defaultPrevented) return
    if (e.key === 'Enter' && submit) {
      e.preventDefault()
      submit()
    }
    if (e.key === 'Escape' && value) {
      e.preventDefault()
      e.stopPropagation()
      clear()
    }
  }
</script>

<div class="filter">
  <Search size={15} />
  <input
    type="text"
    bind:this={input}
    aria-label={label}
    placeholder={label}
    onkeydown={key}
    bind:value
    spellcheck="false"
  />
  {#if value}<button
      class="icon"
      aria-label={t('清空', 'Clear')}
      onclick={clear}
      transition:surface={'hint'}
    >
      <X size={14} />
    </button>{:else if shortcut}<kbd>{shortcut}</kbd>{/if}
</div>

<style>
  .filter {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    min-width: 0;
    flex: 0 1 282px;
    padding: 0 4px 0 10px;
    border: 1px solid var(--line);
    background: var(--panel);
    border-radius: 10px;
    color: var(--subtle);
    font: var(--ui-font);
    transition:
      background-color 150ms var(--ease-out),
      border-color 160ms var(--ease-out),
      box-shadow 160ms var(--ease-out);
  }
  .filter:hover {
    border-color: color-mix(in srgb, var(--ink) 20%, var(--bg));
  }
  .filter:focus-within {
    border-color: color-mix(in srgb, var(--ink) 32%, var(--bg));
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--ink) 4%, transparent);
  }
  input {
    width: 100%;
    min-width: 0;
    flex: 1;
    color: var(--ink);
  }
  .filter button.icon {
    width: 24px;
    height: 24px;
    border-radius: 6px;
  }
  kbd {
    margin-right: 5px;
    font: 11px var(--sans);
    color: var(--subtle);
  }
</style>
