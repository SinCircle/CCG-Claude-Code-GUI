import { invoke } from '@tauri-apps/api/core'
import { version } from '../../package.json'
import {
  compareVersions,
  freshCheck,
  releaseCache,
  releaseForVersion,
  settingsCacheTtl,
  type Release,
} from './releaseCheck'
import { invokeUpdate, type UpdateProgress } from './updateProgress'
import { clearUpdateTasks, stageUpdateTasks, type UpdateTask } from './updateRecovery'

const preference = 'cf:ccgAutoUpdate'
const cycleKey = 'cf:ccgUpdateCycle'
const changelogKey = 'cf:ccgChangelogVersion'
const interval = 12 * 60 * 60 * 1000
const retryDelays = [60_000, 5 * 60_000, 15 * 60_000]
const idleDelay = 5 * 60 * 1000
const cache = releaseCache('cf:ccgUpdateCheck', { version })
type Result = Pick<Release, 'latest' | 'available'>
const messages = {
  network: [
    '无法连接 GitHub，请检查网络后重试。',
    'Could not reach GitHub. Check your connection and retry.',
  ],
  forbidden: ['GitHub 拒绝了更新请求。', 'GitHub denied the update request.'],
  unavailable: [
    'GitHub 暂时不可用，请稍后重试。',
    'GitHub is temporarily unavailable. Try again later.',
  ],
  http: ['GitHub 返回了意外的响应，请稍后重试。', 'Unexpected response from GitHub. Try again later.'],
  timeout: ['连接超时，请稍后重试。', 'The connection timed out. Try again later.'],
  invalid: ['无法读取发布信息，请稍后重试。', 'Could not read the release details. Try again later.'],
  verify: ['更新文件未通过校验，已停止安装。', 'Verification failed. Installation stopped.'],
  changed: ['版本已变化，请重新检查。', 'The version changed. Check for updates again.'],
  write_failed: [
    '无法替换 CCG，请检查文件夹的写入权限。',
    'Could not replace CCG. Check folder permissions.',
  ],
  busy: ['正在更新 CCG，请稍后重试。', 'An update is already in progress.'],
  recovery: [
    '无法保存任务进度，已暂停重启。请等任务结束后重试。',
    'Could not save running tasks. Restart paused. Retry once they finish.',
  ],
  unsupported: ['请使用正式发布的 CCG 检查更新。', 'Updates require a release build of CCG.'],
  restart_failed: [
    '更新已安装，重启失败。请点击「重新启动」重试，或等任务结束后退出并重新打开 CCG。',
    'Update installed. Retry with Restart CCG. Quit and reopen CCG manually only after tasks finish.',
  ],
  failed: ['更新失败，请重试。', 'Update failed. Try again.'],
} as const

type RestartGuard = {
  blocked: () => boolean
  mustFinish?: () => boolean
  flushDrafts?: () => Promise<void>
  context: () => { cwd?: string; sessionId?: string; pendingStartup?: boolean; tasks?: UpdateTask[] }
}

// The download stays with the native process. Only a confirmed or idle
// restart may commit it, even if the settings view has since been closed.
class AppUpdate {
  automatic = $state(false)
  unsaved = $state(false)
  phase = $state<
    | 'idle'
    | 'checking'
    | 'downloading'
    | 'prompt'
    | 'waiting'
    | 'finishing'
    | 'installing'
    | 'restarting'
  >('idle')
  release = $state.raw<Release>()
  progress = $state.raw<UpdateProgress>()
  installed = $state('')
  error = $state.raw<readonly [string, string]>()
  limitedUntil = $state(0)
  private retries = 0
  private guard?: RestartGuard
  private timer?: number
  private checking?: Promise<void>
  private lastAttempt?: number
  private automaticAfter = 0
  private previousVersion?: string

  get committing() {
    return this.phase === 'installing' || this.phase === 'restarting'
  }
  get busy() {
    return this.phase === 'checking' || this.phase === 'downloading' || this.committing
  }
  get waiting() {
    return this.phase === 'waiting'
  }
  get finishing() {
    return this.phase === 'finishing'
  }
  get target() {
    return this.installed || this.release?.latest
  }

  start(guard: RestartGuard) {
    this.guard = guard
    try {
      this.automatic = localStorage.getItem(preference) === '1'
    } catch {
      this.automatic = false
    }
    this.restoreCycle()
    this.release = cache.read(Date.now(), this.automatic ? interval : 'today')
    this.resume()
    return () => {
      this.guard = undefined
      clearTimeout(this.timer)
    }
  }

  // An install or an explicit dismissal starts a new 12-hour cycle. A daily
  // probe or a manual refresh may still show a newer version during that time.
  private rememberCycle(at: number, target = version) {
    if (target === version) this.automaticAfter = at ? at + interval : 0
    try {
      localStorage.setItem(cycleKey, JSON.stringify({ version: target, at }))
    } catch {
      // Keep the in-process deadline even if persistence is unavailable.
    }
  }

  private restoreCycle() {
    let previous: { version: string; at: number } | undefined
    try {
      previous = JSON.parse(localStorage.getItem(cycleKey) || 'null')
    } catch {
      // Absent or malformed state is equivalent to a first launch.
    }
    this.previousVersion = previous?.version
    if (previous?.version === version) {
      this.automaticAfter = freshCheck(previous.at, interval) ? previous.at + interval : 0
      return
    }
    // Also cover a user replacing the portable executable outside CCG.
    const upgraded =
      typeof previous?.version === 'string' && releaseForVersion(previous.version, version)?.available
    this.rememberCycle(upgraded ? Date.now() : 0)
  }

  // The update cycle can already name the target before it has ever run.
  // Keep an independent reading position, including across tray-only restarts.
  async changesSince() {
    try {
      let from = localStorage.getItem(changelogKey)
      if (from === version) return
      if (!from) {
        // Migrate existing installations. An in-app install has a verified
        // backup, a manually replaced executable has the previous cycle.
        const backup = await invoke<string | null>('previous_ccg_version').catch(() => null)
        from = backup ?? this.previousVersion ?? null
      }
      const since = from && compareVersions(from, version) < 0 ? from : undefined
      localStorage.setItem(changelogKey, since ?? version)
      return since
    } catch {
      // An unavailable profile must not interrupt startup or trigger a recurring dialog.
    }
  }

  markChangesShown() {
    try {
      localStorage.setItem(changelogKey, version)
    } catch {
      // The notes remain readable in this window.
    }
  }

  setAutomatic(enabled: boolean) {
    try {
      localStorage.setItem(preference, enabled ? '1' : '0')
      this.unsaved = false
    } catch {
      this.unsaved = true
    }
    this.automatic = enabled
    if (!enabled && this.waiting) this.phase = 'idle'
    this.resume()
  }

  private resume() {
    if (!this.guard || this.phase !== 'idle' || this.installed) return
    if (this.automatic && this.automaticAfter > Date.now()) return this.schedule()
    if (this.automatic && (!this.release || !freshCheck(this.release.checked, interval)))
      void this.check()
    else if (this.automatic && this.release?.available) void this.download('automatic')
    else this.schedule()
  }

  private schedule(delay = interval) {
    clearTimeout(this.timer)
    if (!this.guard || this.installed || (!this.automatic && !this.limitedUntil)) return
    const due =
      this.limitedUntil ||
      (this.automaticAfter > Date.now()
        ? this.automaticAfter
        : this.release
          ? this.release.checked + interval
          : Date.now() + delay)
    this.timer = window.setTimeout(
      () => {
        if (this.limitedUntil) {
          this.limitedUntil = 0
          this.error = undefined
        }
        this.release = undefined
        if (this.automatic) void this.check()
      },
      Math.max(0, due - Date.now()),
    )
  }

  async check(mode: 'daily' | 'cached' | 'force' = 'force') {
    if (this.checking) return this.checking
    if (this.phase !== 'idle' || this.installed || this.limitedUntil) return
    // The first foreground event can immediately follow a failed welcome check.
    if (mode === 'daily' && this.lastAttempt && freshCheck(this.lastAttempt, 'today')) return
    if (
      mode !== 'force' &&
      this.release &&
      freshCheck(this.release.checked, mode === 'daily' ? 'today' : settingsCacheTtl)
    )
      return
    this.lastAttempt = Date.now()
    this.checking = this.query().finally(() => {
      this.checking = undefined
    })
    return this.checking
  }

  private async query() {
    clearTimeout(this.timer)
    this.phase = 'checking'
    this.error = undefined
    try {
      const result = await invoke<Result & { restarted_at?: number }>('check_ccg_update')
      const release = releaseForVersion(version, result.latest)
      if (!release || release.available !== result.available) throw 'invalid'
      // Older versions clear the check cache at installation. Native startup
      // still knows whether this process was launched by the updater.
      const launch = result.restarted_at
      if (launch && freshCheck(launch, interval) && launch + interval > this.automaticAfter) {
        this.rememberCycle(launch)
      }
      this.release = release
      if (!release.available || !this.automatic) this.retries = 0
      cache.write(release)
    } catch (e) {
      this.fail(e)
      return
    }
    this.phase = 'idle'
    this.resume()
  }

  async download(source: 'manual' | 'automatic' = 'manual') {
    if (source === 'manual' && this.waiting) return this.updateNow()
    if (this.phase !== 'idle' || this.installed || !this.release?.available) return
    clearTimeout(this.timer)
    this.phase = 'downloading'
    this.error = undefined
    const expectedVersion = this.release.latest
    try {
      const result = await invokeUpdate<Result>(this, 'download_ccg_update', { expectedVersion })
      if (result.latest !== expectedVersion || result.available !== true) throw 'changed'
    } catch (e) {
      this.fail(e)
      return
    }
    if (source === 'automatic') {
      // Downloading in the background never opens a dialog or takes focus.
      if (this.automatic) this.waitForIdle()
      else this.phase = 'idle'
      return
    }
    await this.apply('manual')
  }

  updateNow() {
    if (this.phase === 'prompt') return this.apply('confirmed')
    if (this.waiting || (this.phase === 'idle' && this.installed)) return this.apply('manual')
  }

  finishPending() {
    if (this.finishing) return this.apply('confirmed')
  }

  cancel() {
    if (this.phase !== 'prompt' && !this.finishing) return
    this.phase = 'idle'
    if (this.automatic && !this.installed) this.rememberCycle(Date.now())
    this.schedule()
  }

  whenIdle() {
    if (this.phase === 'prompt') this.waitForIdle()
  }

  private waitForIdle() {
    this.phase = 'waiting'
    this.activity()
  }

  // Only arm a timer while all workspaces are idle. New work cancels the
  // deadline and finishing it starts a fresh five minutes.
  activity() {
    if (!this.waiting || !this.guard) return
    clearTimeout(this.timer)
    if (this.guard.blocked()) return
    this.timer = window.setTimeout(() => {
      if (this.waiting && this.guard && !this.guard.blocked()) void this.apply('idle')
    }, idleDelay)
  }

  private deferIfBusy(mode: 'manual' | 'confirmed' | 'idle') {
    // Ephemeral work has no transcript to resume. Let it finish even for
    // an explicitly confirmed update. The automatic idle policy is unchanged.
    if (mode === 'confirmed' && this.guard?.mustFinish?.()) {
      this.phase = 'finishing'
      return true
    }
    if (mode === 'confirmed' || !this.guard?.blocked()) return false
    if (mode === 'idle') this.waitForIdle()
    else this.phase = 'prompt'
    return true
  }

  private async apply(mode: 'manual' | 'confirmed' | 'idle') {
    const expectedVersion = this.target
    if (!expectedVersion || !this.guard) return
    clearTimeout(this.timer)
    if (this.deferIfBusy(mode)) return
    this.phase = 'installing'
    if (!this.installed) {
      try {
        const result = await invoke<Result>('install_ccg_update', { expectedVersion })
        if (result.latest !== expectedVersion || result.available !== false) throw 'changed'
        this.installed = expectedVersion
        cache.write()
        this.rememberCycle(Date.now(), expectedVersion)
      } catch (e) {
        this.fail(e)
        return
      }
    }
    // A draft may have changed while a different chat finished. Snapshot
    // the active turns only after disk I/O, including when retrying a restart.
    if (this.guard?.flushDrafts) await this.guard.flushDrafts()
    if (!this.guard || this.deferIfBusy(mode)) return
    this.release = undefined
    await this.restart()
  }

  async restart() {
    if (!this.guard || !this.installed || this.phase === 'restarting') return
    this.phase = 'restarting'
    this.error = undefined
    const { tasks, ...context } = this.guard.context()
    let recoveryKey: string | undefined
    if (tasks?.length && !context.pendingStartup) {
      try {
        recoveryKey = stageUpdateTasks(this.installed, tasks)
      } catch {
        this.error = messages.recovery
        this.phase = 'idle'
        return
      }
    }
    try {
      await invoke('restart_ccg', { expectedVersion: this.installed, ...context, recoveryKey })
    } catch {
      if (recoveryKey) clearUpdateTasks()
      this.error = messages.restart_failed
      this.phase = 'idle'
    }
  }

  private fail(e: unknown) {
    this.phase = 'idle'
    this.release = undefined
    cache.write()
    if (e && typeof e === 'object' && 'retry_after' in e && typeof e.retry_after === 'number') {
      this.limitedUntil = Date.now() + (e.retry_after + 1) * 1000
      const time = new Date(this.limitedUntil).toLocaleTimeString()
      this.error = [
        `GitHub 请求已达上限，${time} 后可重试。`,
        `GitHub rate limit reached. Try again after ${time}.`,
      ]
      this.schedule()
      return
    }
    this.error =
      typeof e === 'string' && Object.hasOwn(messages, e)
        ? messages[e as keyof typeof messages]
        : messages.failed
    const transient = e === 'network' || e === 'timeout' || e === 'unavailable'
    const delay = transient && this.automatic ? retryDelays[this.retries++] : undefined
    if (!delay) this.retries = 0
    this.schedule(delay)
  }
}

export const appUpdate = new AppUpdate()
