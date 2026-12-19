import { invoke } from '@tauri-apps/api/core'

type CliInfo = { path: string; version: string }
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
  private resetFeedback?: number
  result = $state<keyof typeof messages | ''>('')
  get message() {
    return this.result ? messages[this.result] : undefined
  }
  get retry() {
    return !!this.result && !['updated', 'current', 'unchanged'].includes(this.result)
  }
  async refresh() {
    if (this.reading || this.updating) return
    this.reading = true
    try {
      const info = await invoke<CliInfo>('cli_info')
      if (!info.version || !info.path) throw Error()
      if (info.version !== this.info?.version || info.path !== this.info?.path) this.result = ''
      this.info = info
    } catch {
      this.info = undefined
      this.result = 'missing'
    } finally {
      this.reading = false
    }
  }
  async update() {
    if (this.updating || this.reading) return
    if (!this.info) return this.refresh()
    window.clearTimeout(this.resetFeedback)
    this.updating = true
    this.result = ''
    try {
      const { info, result } = await invoke<Update>('update_cli', { expectedPath: this.info.path })
      this.info = info
      this.result = result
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
