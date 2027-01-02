import { readable } from 'svelte/store'

// Share one clock across visible counters. Background windows catch up on
// their first visible frame. Actual request deadlines run independently.
export const clock = readable(Date.now(), (set) => {
  let timer: number | undefined
  const update = () => set(Date.now())
  function sync() {
    clearInterval(timer)
    if (document.hidden) return
    update()
    timer = window.setInterval(update, 1000)
  }
  sync()
  document.addEventListener('visibilitychange', sync)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', sync)
  }
})
