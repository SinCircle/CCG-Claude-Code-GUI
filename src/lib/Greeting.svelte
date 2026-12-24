<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'

  let { text }: { text: string } = $props()
  const letters = $derived([...text])
  const still = new MediaQuery('(prefers-reduced-motion: reduce), (forced-colors: active)')
  const narrow = '0235789ABCDEFGHKMNRXYZ#%&?≠±'
  const wide = narrow + '∷∑∆◊⊕※⌘アイオカキサナユロノハリワ木水月山入千井央'
  const random = (n: number) => Math.floor(Math.random() * n)
  let hidden = $state(document.hidden)
  let glyphs = $state.raw<string[]>([])
  let introduced = false

  $effect(() => {
    if (hidden || still.current) return
    const slots = letters.flatMap((letter, i) => (letter.trim() ? [i] : []))
    if (!slots.length) return
    let timer: number

    function rest() {
      timer = window.setTimeout(
        () => {
          const first = slots[random(slots.length)]
          const others = slots.filter((i) => i !== first)
          const pair = others.length && Math.random() < 0.4
          scramble(pair ? [first, others[random(others.length)]] : [first])
        },
        3000 + random(2500),
      )
    }

    function scramble(indices: number[], intro = false) {
      // Release the whole line in roughly a second, regardless of its language.
      const stops = indices.map((_, i) =>
        intro ? 4 + Math.round((i * 9) / indices.length) + random(2) : 3 + i + random(2),
      )
      let frame = 0
      function paint() {
        const next: string[] = []
        indices.forEach((index, i) => {
          if (frame >= stops[i]) return
          const symbols = /\p{ASCII}/u.test(letters[index]) ? narrow : wide
          next[index] = symbols[random(symbols.length)]
        })
        glyphs = next
        frame++
        if (next.length) timer = window.setTimeout(paint, 72)
        else rest()
      }
      paint()
    }

    if (introduced) rest()
    else scramble(slots, true)
    introduced = true
    return () => {
      clearTimeout(timer)
      glyphs = []
    }
  })
</script>

<svelte:document onvisibilitychange={() => (hidden = document.hidden)} />
<h1 class="greeting" aria-label={text}>
  {#each letters as letter, i}
    <span aria-hidden="true" data-glyph={glyphs[i]}>{letter}</span>
  {/each}
</h1>

<style>
  .greeting {
    display: flex;
    margin: 18px 0 0;
    font-size: 21px;
    line-height: 1.4;
    font-weight: 500;
    white-space: pre;
  }
  span:lang(zh):last-child {
    margin-right: -0.45em;
  }
  /* The original letters set the width. Only the overlay changes. */
  @media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
    span {
      transition: color 360ms var(--ease-out);
    }
  }
  [data-glyph] {
    position: relative;
    color: var(--accent);
    transition: none;
  }
  [data-glyph]::after {
    content: attr(data-glyph);
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    overflow: clip;
    background: var(--bg);
    color: var(--muted);
    font-size: 0.9em;
    font-weight: 400;
  }
  [data-glyph]:lang(en)::after {
    font-family: var(--mono);
    font-size: 0.7em;
  }
</style>
