import { invoke } from '@tauri-apps/api/core'
import {
  cachedRelease,
  installedVersion,
  releaseFor,
  saveRelease,
  type CliInfo,
  type Release,
} from './kernelCheck'

type Update = { info: CliInfo; result: 'updated' | 'current' | 'unchanged' }

const messages = {
  updated: ['新会话将使用新版本。', 'New sessions will use the updated version.'],
  current: ['已是最新版本', 'Up to date'],
  unchanged: ['当前版本未变', 'Version unchanged'],
  missing: [
    '无法读取本机 Claude Code，请检查安装。',
    'Could not find a working Claude Code installation.',
  ],
  network: ['无法连接更新服务，请检查网络后重试。', 'Check your connection and try again.'],
  busy: ['已有更新在进行，请稍后重试。', 'Another update is in progress. Try again later.'],
  access: [
    '文件被占用或无写入权限。请结束相关任务后重试。',
    'File locked or access denied. Finish active tasks and retry.',
  ],
  managed: [
    '请通过原安装工具更新 Claude Code。',
    'Update Claude Code with the package manager used to install it.',
  ],
  timeout: ['更新超时，请稍后重试。', 'Update timed out. Try again later.'],
  verify: ['无法确认更新后的版本，请重新检查。', 'Could not verify the installed version. Check again.'],
  changed: ['安装位置已变化，请重新检查。', 'Installation changed. Check again.'],
  failed: ['更新未完成，请重试。', 'Update failed. Try again.'],
} as const

// Shared by all workspaces. Closing settings never cancels an in-flight update.
class Kernel {
  info = $state.raw<CliInfo>()
  reading = $state(false)
  updating = $state(false)
  checking = $state(false)
  checkFailed = $state(false)
  release = $state.raw<Release>()
  private generation = 0
  private resetFeedback?: number
  result = $state<keyof typeof messages | ''>('')
  get message() {
    return this.result ? messages[this.result] : undefined
  }
  get retry() {
    return !!this.result && !['updated', 'current', 'unchanged'].includes(this.result)
  }
  get current() {
    return this.result === 'updated' || this.result === 'current' || this.release?.available === false
  }
  async refresh(check: 'none' | 'cached' | 'force' = 'none') {
    if (this.reading || this.updating || this.checking) return
    this.reading = true
    try {
      const info = await invoke<CliInfo>('cli_info')
      if (!info.version || !info.path) throw Error()
      if (
        info.version !== this.info?.version ||
        info.path !== this.info?.path ||
        check === 'force' ||
        this.result === 'missing'
      )
        this.result = ''
      this.info = info
      this.release = cachedRelease(info)
      this.checkFailed = false
      if (check === 'force' || (check === 'cached' && !this.release)) {
        this.result = ''
        void this.check(info)
      }
    } catch {
      this.info = undefined
      this.release = undefined
      this.checkFailed = false
      this.result = 'missing'
    } finally {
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
  async update() {
    if (this.updating || this.reading || this.current) return
    if (!this.info) return this.refresh('cached')
    // Updating never waits for a network probe. An older response must not
    // overwrite the CLI's verified post-update version or its cache.
    this.generation++
    this.checking = this.checkFailed = false
    this.release = undefined
    saveRelease(this.info)
    window.clearTimeout(this.resetFeedback)
    this.updating = true
    this.result = ''
    try {
      const { info, result } = await invoke<Update>('update_cli', { expectedPath: this.info.path })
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
      this.result = Object.hasOwn(messages, code) ? (code as keyof typeof messages) : 'failed'
      if (['missing', 'verify', 'changed'].includes(code)) this.info = undefined
    } finally {
      this.updating = false
    }
  }
}

export const kernel = new Kernel()
