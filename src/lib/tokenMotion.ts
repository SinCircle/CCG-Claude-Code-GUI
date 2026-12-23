// The same counter follows a turn between the status row and tool groups.
// Never advance past the latest sample, even during a long network wait.
export class TokenMotion {
  private from = 0
  private target = 0
  private since = 0
  private duration = 0
  private listeners = new Set<(reset: boolean) => void>()

  subscribe(fn: (reset: boolean) => void) {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  reset() {
    this.from = this.target = this.duration = 0
    for (const fn of this.listeners) fn(true)
  }

  set(target: number, now: number) {
    if (this.target === target) return
    this.from = this.position(now)
    this.target = target
    this.since = now
    const distance = Math.abs(target - this.from)
    // Small batches advance one integer per step. Catch up in under half
    // a second on large packets instead of accumulating a backlog.
    this.duration = Math.min(440, 32 + 24 * Math.min(12, distance) + Math.sqrt(distance) * 3)
    for (const fn of this.listeners) fn(false)
  }

  private position(now: number) {
    const elapsed = Math.max(0, now - this.since)
    if (elapsed >= this.duration) return this.target
    return this.from + ((this.target - this.from) * elapsed) / this.duration
  }

  sample(now: number, reduceMotion = false) {
    const value = reduceMotion ? this.target : Math.round(this.position(now))
    return { value, moving: value !== this.target }
  }
}
