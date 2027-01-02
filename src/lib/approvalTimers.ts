import { SvelteMap, SvelteSet } from 'svelte/reactivity'

type Owner = {
  approvals: object[]
  reply: (request: object, allow: boolean, answers?: undefined, reason?: string) => Promise<void>
}

// Own the timeout outside the dock. Switching chats, opening settings or
// remounting the dialog must not restart a request or forget an interaction.
export class ApprovalTimers {
  readonly deadlines = new SvelteMap<object, number>()
  readonly sending = new SvelteSet<object>()
  private touched = new WeakSet<object>()
  private timers = new Map<object, ReturnType<typeof setTimeout>>()
  private seconds = 0

  private clear(request: object) {
    clearTimeout(this.timers.get(request))
    this.timers.delete(request)
    this.deadlines.delete(request)
  }

  interact(request: object) {
    this.touched.add(request)
    this.clear(request)
  }

  // Both manual and automatic responses take the same lock before any IPC.
  begin(request: object) {
    if (this.sending.has(request)) return false
    this.interact(request)
    this.sending.add(request)
    return true
  }

  sync(tabs: readonly Owner[], seconds: number) {
    const heads = new Map<object, Owner>()
    for (const tab of tabs) {
      const request = tab.approvals[0]
      if (request && seconds && !this.touched.has(request)) heads.set(request, tab)
    }
    for (const request of this.timers.keys()) {
      if (!heads.has(request) || seconds !== this.seconds) this.clear(request)
    }
    this.seconds = seconds
    for (const [request, tab] of heads) {
      if (this.timers.has(request)) continue
      this.deadlines.set(request, Date.now() + seconds * 1000)
      const timer = setTimeout(() => {
        if (this.timers.get(request) !== timer) return
        this.clear(request)
        if (tab.approvals[0] !== request) return
        this.touched.add(request)
        void tab.reply(
          request,
          false,
          undefined,
          `Automatically declined after ${seconds}s without user interaction.`,
        )
      }, seconds * 1000)
      this.timers.set(request, timer)
    }
  }
}

export const approvalTimers = new ApprovalTimers()
