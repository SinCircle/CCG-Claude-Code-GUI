<script lang="ts">
  import { LoaderCircle } from 'lucide-svelte'
  import { t } from '../session.svelte'
  let {
    checked,
    label,
    disabled = false,
    busy = false,
    onchange,
  }: {
    checked: boolean
    label: string
    disabled?: boolean
    busy?: boolean
    onchange: (value: boolean) => void
  } = $props()
</script>

<button
  class="menu-switch"
  role="switch"
  type="button"
  aria-label={label}
  aria-checked={checked}
  {disabled}
  aria-disabled={disabled || busy}
  aria-busy={busy}
  onclick={() => {
    if (!busy && !disabled) onchange(!checked)
  }}
>
  <span class="switch-track">
    <span class="switch-thumb">
      {#if busy}<LoaderCircle class="spin" size={10} aria-label={t('正在设置', 'Saving')} />{/if}
    </span>
  </span>
</button>

<style>
  /* Keep the hit target larger than the visible track. */
  button.menu-switch {
    flex: none;
    width: 36px;
    height: 32px;
    justify-content: flex-end;
    background: transparent;
    outline: none;
    opacity: 1;
  }
  .menu-switch[aria-disabled='true'] {
    cursor: progress;
  }
  .switch-track {
    display: flex;
    align-items: center;
    width: 32px;
    height: 18px;
    border-radius: 999px;
    padding: 2px;
    background: color-mix(in srgb, var(--ink) 29%, var(--panel));
    transition: background-color 160ms var(--ease-out);
  }
  .menu-switch[aria-checked='true'] .switch-track {
    background: var(--ink);
  }
  .menu-switch:enabled:hover .switch-track {
    background: color-mix(in srgb, var(--ink) 40%, var(--panel));
  }
  .menu-switch:enabled[aria-checked='true']:hover .switch-track {
    background: color-mix(in srgb, var(--ink) 86%, var(--panel));
  }
  .menu-switch:focus-visible .switch-track {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .switch-thumb {
    display: grid;
    place-items: center;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--panel);
    box-shadow: 0 1px 2px #0002;
    transition: transform 180ms cubic-bezier(0.25, 0.8, 0.25, 1);
  }
  .switch-thumb :global(.spin) {
    transition: opacity 80ms ease 180ms;
    @starting-style {
      opacity: 0;
    }
  }
  .menu-switch[aria-checked='true'] .switch-thumb {
    transform: translateX(14px);
  }
</style>
