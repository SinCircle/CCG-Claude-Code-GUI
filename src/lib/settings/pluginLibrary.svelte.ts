import { invoke } from '@tauri-apps/api/core'

export type PluginTab = 'list' | 'catalog' | 'markets'
export type Scope = 'user' | 'project' | 'local'
export type PluginChange = {
  action:
    | 'install'
    | 'enable'
    | 'disable'
    | 'uninstall'
    | 'update'
    | 'addMarket'
    | 'updateMarket'
    | 'removeMarket'
  target: string
  scope?: Scope
}
export type Plugin = {
  id: string
  displayName?: string
  description?: string
  source?: string
  scope?: string
  version?: string
  enabled?: boolean
  isMod?: boolean
  hasErrors?: boolean
}
export type Market = { name: string; source?: string; scope?: string }

export function scopeOf(scope?: string): Scope | undefined {
  if (scope === 'user' || scope === 'local' || scope === 'project') return scope
}

export function pluginRow(item: Plugin) {
  const [short, market] = item.id.split('@')
  const name = item.displayName || short
  const scope = scopeOf(item.scope)
  const builtin = market === 'builtin'
  const editable = !!scope && typeof item.enabled === 'boolean'
  return {
    ...item,
    name,
    market,
    scope,
    builtin,
    editable,
    removable: editable && !builtin && market !== 'skills-dir',
    key: item.id + ':' + item.scope,
    search: [item.id, name, item.description, item.isMod ? 'mod 模组' : '', item.source]
      .join(' ')
      .toLowerCase(),
  }
}

type Row = ReturnType<typeof pluginRow>

export class PluginLibrary {
  constructor(readonly cwd: string) {}
  tab = $state<PluginTab>('list')
  plugins = $state.raw<Row[]>([])
  markets = $state.raw<Market[]>([])
  loading = $state(false)
  changing = $state.raw<PluginChange>()
  problem = $state('')
  private sequence = 0
  private catalog?: Row[]

  private request<T>(request: { action: PluginTab } | PluginChange) {
    return invoke<T>('plugin_request', { cwd: this.cwd, request })
  }

  async load(tab = this.tab, refresh = false) {
    if (this.changing) return
    return this.read(tab, refresh)
  }

  private async read(tab: PluginTab, refresh: boolean) {
    const ticket = ++this.sequence
    if (tab !== this.tab) {
      this.plugins = []
      this.markets = []
    }
    this.tab = tab
    this.problem = ''
    this.loading = true
    try {
      if (tab === 'markets') {
        const rows = await this.request<Market[]>({ action: tab })
        if (ticket === this.sequence) this.markets = rows
      } else if (tab === 'catalog' && this.catalog && !refresh) {
        this.plugins = this.catalog
      } else {
        const items = await this.request<Plugin[]>({ action: tab })
        if (ticket !== this.sequence) return
        const rows = [...new Map(items.map(pluginRow).map((row) => [row.key, row])).values()]
        if (tab === 'catalog') this.catalog = rows
        this.plugins = rows
      }
    } catch (e) {
      if (ticket === this.sequence) this.problem = String(e)
    } finally {
      if (ticket === this.sequence) this.loading = false
    }
  }

  async change(op: PluginChange) {
    if (this.changing || this.loading) return
    this.changing = op
    this.problem = ''
    try {
      const result = await this.request<{ current: boolean }>(op)
      if (op.action === 'install' && this.tab === 'catalog') {
        this.catalog = this.plugins = this.plugins.filter((row) => row.id !== op.target)
      } else {
        if (op.action !== 'enable' && op.action !== 'disable') this.catalog = undefined
        // Retain the visible rows and pending switch until the CLI confirms
        // the new state, including dependencies and higher-precedence settings.
        await this.read(this.tab, true)
      }
      return result
    } catch (e) {
      this.problem = String(e)
    } finally {
      this.changing = undefined
    }
  }
}
