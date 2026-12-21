<script lang="ts">
  let { size = 16 }: { size?: number } = $props()
</script>

<svg
  class="background-command"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M6.5 3h12.25A3.25 3.25 0 0 1 22 6.25V16" />
  <rect x="2" y="7" width="16" height="14" rx="3" />
  <path d="m6 11.25 2.75 2.75L6 16.75m5.5 0h3" />
</svg>
