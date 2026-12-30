<script lang="ts">
  import type { ReviewFragment } from './reviewSyntax'
  let { parts, removed }: { parts: ReviewFragment[]; removed: boolean } = $props()
</script>

{#each parts as part}{#if part.changed}<mark class:removed>
      {part.text}
    </mark>{:else if part.syntax}<span class={part.syntax}>
      {part.text}
    </span>{:else}{part.text}{/if}{/each}

<style>
  mark {
    color: inherit;
    background: color-mix(in srgb, var(--green) 24%, transparent);
    border-radius: 2px;
    box-decoration-break: clone;
  }
  mark.removed {
    background: color-mix(in srgb, var(--red) 23%, transparent);
  }
  @media (forced-colors: active) {
    mark {
      text-decoration: underline;
    }
  }
</style>
