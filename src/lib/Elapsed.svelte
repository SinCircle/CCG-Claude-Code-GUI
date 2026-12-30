<script lang="ts">
  import { instant } from './motion'

  let { value, enter = false }: { value: string; enter?: boolean } = $props()

  // Tabular digits replace one another in place. Only a new column or a
  // change of units can move the neighbouring caption and metrics.
  function fit(node: HTMLElement, initial: string) {
    const digits = node.firstElementChild as HTMLElement
    const timing = { duration: 165, easing: 'cubic-bezier(.22,.72,.2,1)' }
    let width = 0
    let length = initial.length
    let resize: Animation | undefined
    function measure(reveal: boolean) {
      const from = resize?.playState === 'running' ? node.getBoundingClientRect().width : width
      width = digits.getBoundingClientRect().width
      resize?.cancel()
      if (!width || (!from && !reveal) || width === from || instant()) return
      resize = node.animate({ width: [from + 'px', width + 'px'] }, timing)
      if (reveal) digits.animate({ opacity: [0, 1] }, timing)
    }
    measure(enter)
    return {
      update(text: string) {
        if (length === text.length) return
        length = text.length
        measure(false)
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
