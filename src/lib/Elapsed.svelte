<script lang="ts">
  import { elapsedTiming, instant } from './motion'

  let { value }: { value: string } = $props()

  // Tabular digits replace one another in place. Only a new column or a
  // change of units can move the neighbouring caption and metrics.
  function fit(node: HTMLElement, initial: string) {
    const digits = node.firstElementChild as HTMLElement
    let width = digits.getBoundingClientRect().width
    let length = initial.length
    let resize: Animation | undefined
    return {
      update(text: string) {
        if (length === text.length) return
        length = text.length
        const from = resize?.playState === 'running' ? node.getBoundingClientRect().width : width
        width = digits.getBoundingClientRect().width
        resize?.cancel()
        if (!width || !from || width === from || instant()) return
        resize = node.animate({ width: [from + 'px', width + 'px'] }, elapsedTiming)
      },
    }
  }
</script>

<span class="elapsed" use:fit={value}><span class="digits">{value}</span></span>

<style>
  .elapsed {
    display: inline-block;
    overflow: clip;
    vertical-align: bottom;
    font-variant-numeric: tabular-nums;
    white-space: pre;
  }
  .digits {
    display: inline-block;
    width: max-content;
  }
</style>
