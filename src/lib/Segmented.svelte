<script lang="ts" generics="T extends string | number">
  import type { Monitor } from 'lucide-svelte'

  let {
    label,
    value,
    options,
    onchange,
    disabled = false,
    variant = 'seg',
  }: {
    label: string
    value: T
    options: readonly { value: T; label: string; title?: string; icon?: typeof Monitor }[]
    onchange: (value: T) => void
    disabled?: boolean
    variant?: 'seg' | 'steps' | 'modes' | 'views'
  } = $props()

  let group: HTMLDivElement
  let thumb: HTMLSpanElement
  // Use layout coordinates, unaffected by a popup's entrance transform.
  // Labels, font loading and wrapping can move a button without resizing it.
  $effect(() => {
    const index = options.findIndex((option) => option.value === value)
    const buttons = group.querySelectorAll('button')
    const selected = buttons[index]
    if (!selected) {
      thumb.hidden = true
      return
    }
    function align() {
      thumb.style.transform = 'translate(' + selected.offsetLeft + 'px,' + selected.offsetTop + 'px)'
      thumb.style.width = selected.offsetWidth + 'px'
      thumb.style.height = selected.offsetHeight + 'px'
    }
    // Measuring the button flushes layout. Keep the thumb hidden until its
    // first position is complete, so there is no transition from the origin.
    align()
    thumb.hidden = false
    const observer = new ResizeObserver(align)
    observer.observe(group)
    for (const button of buttons) observer.observe(button)
    return () => observer.disconnect()
  })
</script>

<div
  class="segments {variant}"
  class:raised={variant === 'seg' || variant === 'steps'}
  role="group"
  aria-label={label}
  bind:this={group}
>
  <span class="thumb" aria-hidden="true" bind:this={thumb} hidden></span>
  {#each options as option (option.value)}
    {@const Icon = option.icon}
    <button
      type="button"
      {disabled}
      title={option.title}
      data-mode={variant === 'modes' ? option.value : undefined}
      aria-pressed={value === option.value}
      onclick={() => onchange(option.value)}
    >
      {#if Icon}<Icon size={14} />{/if}
      {option.label}
    </button>
  {/each}
</div>

<style>
  .segments {
    position: relative;
    isolation: isolate;
    display: flex;
    max-width: 100%;
    gap: 2px;
  }
  .thumb {
    position: absolute;
    top: 0;
    left: 0;
    pointer-events: none;
    z-index: -1;
    background: color-mix(in srgb, var(--ink) 7%, transparent);
    border-radius: 7px;
    transition:
      transform 220ms var(--ease-out),
      width 220ms var(--ease-out),
      height 220ms var(--ease-out);
  }
  .raised {
    padding: 3px;
    border-radius: 10px;
    background: var(--hover);
  }
  .raised .thumb {
    background: var(--panel);
    box-shadow:
      0 1px 3px #0001,
      0 0 0 1px #00000003;
  }
  button {
    border-radius: 7px;
    color: var(--muted);
    padding: 4px 9px;
  }
  button:focus-visible {
    outline-offset: -2px;
  }
  button[aria-pressed='true'],
  button:hover {
    background: transparent;
    color: var(--ink);
  }
  .seg {
    display: grid;
    grid-auto-columns: 1fr;
    grid-auto-flow: column;
    gap: 0;
  }
  .seg button {
    font-size: 13px;
    min-height: 28px;
  }
  @container settings (max-width:325px) {
    .seg button {
      padding-inline: 6px;
    }
    .seg button :global(svg) {
      display: none;
    }
  }
  .steps {
    margin: 3px 4px 4px;
    flex-wrap: wrap;
  }
  .steps button {
    font-size: 12px;
    padding: 6px 5px;
    flex: 1;
  }
  .modes button {
    height: 26px;
    padding-block: 0;
    font-weight: 500;
  }
  .views {
    margin-left: -6px;
    gap: 3px;
  }
  .views button {
    padding: 3px 7px;
    line-height: 18px;
  }
  @media (prefers-reduced-motion: reduce) {
    .thumb {
      transition: none;
    }
  }
  @media (forced-colors: active) {
    button[aria-pressed='true'] {
      box-shadow: none;
      outline: 1px solid Highlight;
      outline-offset: -1px;
    }
  }
</style>
