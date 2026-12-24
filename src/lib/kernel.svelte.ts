import { invoke } from '@tauri-apps/api/core'
import { invokeUpdate, type UpdateProgress } from './updateProgress'
import { freshCheck, settingsCacheTtl } from './releaseCheck'
import {
  cachedRelease,
  installedVersion,
  releaseFor,
  saveRelease,
  type CliInfo,
  type Release,
} from './kernelCheck'

type Update = { info: CliInfo; result: 'installed' | 'updated' | 'current' | 'unchanged' }

const messages = {
  installed: ['已安装 Claude Code。', 'Claude Code installed.'],
  updated: ['新会话将使用新版本。', 'New sessions will use the updated version.'],
  current: ['已是最新版本', 'Up to date'],
  unchanged: ['当前版本未变', 'Version unchanged'],
  network: ['无法连接下载服务，请检查网络后重试。', 'Check your connection and try again.'],
  busy: ['正在安装或更新，请稍后重试。', 'An installation or update is in progress.'],
  access: [
    '文件被占用或无写入权限。请结束相关任务后重试。',
    'File locked or access denied. Finish active tasks and retry.',
  ],
  managed: [
    '请通过原安装工具更新 Claude Code。',
    'Update Claude Code with the package manager used to install it.',
  ],
  timeout: ['操作超时，请稍后重试。', 'The operation timed out. Try again later.'],
  verify: [
    '无法读取 Claude Code 版本，请重新检查。',
    'Could not verify the installed version. Check again.',
  ],
  integrity: [
    '安装文件校验未通过，已停止安装。',
    'Installer verification failed. Installation stopped.',
  ],
  installFailed: ['安装未完成，请重试。', 'Installation failed. Try again.'],
  changed: ['安装位置已变化，请重新检查。', 'Installation changed. Check again.'],
  failed: ['更新未完成，请重试。', 'Update failed. Try again.'],
} as const

// Shared by all workspaces. Closing settings never cancels an in-flight update.
class Kernel {
  info = $state.raw<CliInfo>()
  missing = $state(false)
  reading = $state(false)
  updating = $state(false)
  progress = $state.raw<UpdateProgress>()
  checking = $state(false)
  checkFailed = $state(false)
  release = $state.raw<Release>()
  private generation = 0
  private lookup?: Promise<CliInfo | undefined>
  private detected?: number
  private resetFeedback?: number
  result = $state<keyof typeof messages | ''>('')
  get message() {
    return this.result ? messages[this.result] : undefined
  }
  get retry() {
    return !!this.result && !['installed', 'updated', 'current', 'unchanged'].includes(this.result)
  }
  get installing() {
    return this.updating && this.missing
  }
  get current() {
    return (
      this.result === 'installed' ||
      this.result === 'updated' ||
      this.result === 'current' ||
      this.release?.available === false
    )
  }
  private invalidate() {
    this.generation++
    this.checking = this.checkFailed = false
    this.detected = this.release = undefined
    this.result = ''
  }
  markMissing() {
    if (this.updating) return
    this.invalidate()
    this.info = undefined
    this.missing = true
  }
  // A new launcher can report its version before a probe of the old one
  // returns. Keep the channel and offer only for the same installation.
  recordLanding(path: string, version: string) {
    if (this.info?.path === path && installedVersion(this.info) === installedVersion({ path, version }))
      return
    this.invalidate()
    this.info = { path, version }
  }
  async refresh(check: 'none' | 'daily' | 'cached' | 'force' = 'none') {
    if (this.updating || this.checking) return
    const ttl = check === 'cached' ? settingsCacheTtl : 'today'
    if (
      (check === 'cached' || check === 'daily') &&
      this.info &&
      this.release &&
      freshCheck(this.release.checked, ttl)
    )
      return
    // A foreground event can race the first-run detection or the Settings
    // page. Share the local lookup without losing a pending version check.
    const info =
      check === 'daily' && this.info && this.detected && freshCheck(this.detected, 'today')
        ? this.info
        : await (this.lookup ??= this.detect())
    if (!info || this.info !== info || this.checking || this.updating) return
    this.release = cachedRelease(info, Date.now(), ttl)
    if (check === 'force' || (check !== 'none' && !this.release)) {
      this.result = ''
      void this.check(info)
    }
  }
  private async detect() {
    this.reading = true
    try {
      const info = await invoke<CliInfo>('cli_info')
      if (!info.version || !info.path) throw Error()
      if (info.version !== this.info?.version || info.path !== this.info?.path) this.result = ''
      this.missing = false
      this.info = info
      this.detected = Date.now()
      this.checkFailed = false
      return info
    } catch (e) {
      if (e === 'missing') this.markMissing()
      else {
        // An existing but unreadable installation must never be overwritten.
        this.missing = false
        this.info = this.release = undefined
        this.checkFailed = false
        this.result = e === 'timeout' ? 'timeout' : 'verify'
      }
    } finally {
      this.lookup = undefined
      this.reading = false
    }
  }
  private async check(info: CliInfo) {
    const request = ++this.generation
    this.checking = true
    try {
      if (!info.channel) throw Error()
      const latest = await invoke<string>('check_cli_update', { channel: info.channel })
      if (request !== this.generation) return
      const release = releaseFor(info, latest)
      if (!release) throw Error()
      this.release = release
      saveRelease(info, release)
    } catch {
      if (request !== this.generation) return
      this.release = undefined
      this.checkFailed = true
      saveRelease(info)
    } finally {
      if (request === this.generation) this.checking = false
    }
  }
  async update(install = false) {
    if (this.updating || this.reading || this.current) return
    const path = this.info?.path
    if (install ? !this.missing : !path) return this.refresh('cached')
    // Updating never waits for a network probe. An older response must not
    // overwrite the CLI's verified post-update version or its cache.
    this.generation++
    this.checking = this.checkFailed = false
    this.release = undefined
    if (this.info) saveRelease(this.info)
    window.clearTimeout(this.resetFeedback)
    this.updating = true
    this.result = ''
    try {
      const { info, result } = install
        ? await invokeUpdate<Update>(this, 'install_cli')
        : await invokeUpdate<Update>(this, 'update_cli', { expectedPath: path })
      if (!info?.version || !info.path) throw 'verify'
      this.missing = false
      this.info = info
      this.result = result
      if (result !== 'unchanged') {
        this.release = releaseFor(info, installedVersion(info))
        saveRelease(info, this.release)
      }
      this.resetFeedback = window.setTimeout(() => {
        if (this.result === result) this.result = ''
      }, 3200)
    } catch (e) {
      const code = String(e)
      if (code === 'missing' || code === 'changed') {
        this.updating = false
        return this.refresh('cached')
      }
      if (code === 'verify') {
        this.info = undefined
        this.missing = false
      }
      this.result =
        install && !['access', 'busy', 'network', 'timeout', 'integrity', 'verify'].includes(code)
          ? 'installFailed'
          : Object.hasOwn(messages, code)
            ? (code as keyof typeof messages)
            : 'failed'
    } finally {
      this.updating = false
    }
  }
}

export const kernel = new Kernel()
