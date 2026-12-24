import { untrack } from 'svelte'
import { appUpdate } from './appUpdate.svelte'
import { kernel } from './kernel.svelte'
import { ui } from './session.svelte'

export const dailyUpdates = {
  get ccg() {
    return !appUpdate.installed && !!appUpdate.release?.available
  },
  get cli() {
    return !kernel.missing && !!kernel.release?.available
  },
  get available() {
    return this.ccg || this.cli
  },

  // The native foreground signal also fires when a tray-resident window
  // reopens. A failed probe must not retry on every focus change.
  start() {
    return $effect.root(() => {
      let opened = ''
      $effect(() => {
        if (!ui.foreground) return
        const today = new Date().toDateString()
        if (opened === today) return
        opened = today
        untrack(() => {
          void appUpdate.check('daily')
          void kernel.refresh('daily')
        })
      })
    })
  },
}
