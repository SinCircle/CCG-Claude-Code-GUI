import type { ui } from '../session.svelte'

type Session = Pick<typeof ui.app, 'control' | 'generation' | 'status' | 'mcp'>
type Change =
  | { subtype: 'mcp_toggle'; serverName: string; enabled: boolean }
  | { subtype: 'mcp_reconnect'; serverName: string }

const states = ['connected', 'failed', 'needs-auth', 'pending', 'disabled'] as const
type Server = {
  name: string
  status: (typeof states)[number] | 'unknown'
  tools?: { name: string }[]
}

// Config, error text and even tool descriptions can include credentials.
// Keep the original server key for the control channel, without normalizing it.
function serverRows(rows: any[]) {
  const servers = new Map<string, Server>()
  for (const row of rows) {
    if (typeof row?.name !== 'string' || !row.name.trim()) continue
    const tools = Array.isArray(row.tools)
      ? row.tools.flatMap((tool: any) =>
          typeof tool?.name === 'string' && tool.name.trim() ? [{ name: tool.name }] : [],
        )
      : undefined
    servers.set(row.name, {
      name: row.name,
      status: states.includes(row.status) ? row.status : 'unknown',
      tools,
    })
  }
  return [...servers.values()]
}

function unsupported(error: unknown) {
  return /unsupported|not supported|unknown (?:control )?(?:request|subtype|command)/i.test(
    String(error),
  )
}

export class McpList {
  // A user may leave the page and return while a change is still being applied.
  // Join that operation instead of issuing an earlier, potentially stale read.
  private static pending = new WeakMap<Session, McpList>()
  static open(session: Session) {
    const existing = this.pending.get(session)
    return existing?.generation === session.generation ? existing : new McpList(session)
  }

  servers = $state.raw<Server[]>([])
  refreshing = $state(false)
  changing = $state.raw<Change>()
  stale = $state(true)
  issue = $state<'' | 'status' | 'unsupported' | 'toggle' | 'reconnect'>('')
  issueFor = $state('')
  private revision = 0
  private generation: number

  constructor(private session: Session) {
    this.generation = session.generation
    this.servers = Array.isArray(session.mcp) ? serverRows(session.mcp) : []
  }

  dispose() {
    if (!this.changing) ++this.revision
  }

  async refresh(change?: Change, background = false) {
    const session = this.session
    const active = () => session.status === 'ready' && session.generation === this.generation
    if (!active() || this.changing || (change && this.stale)) return
    const revision = ++this.revision
    const current = () => active() && revision === this.revision
    this.changing = change
    this.refreshing = !background

    // A change returns no status. Read back even on failure: the CLI may have
    // enabled the server but failed while connecting to it.
    if (change) {
      McpList.pending.set(session, this)
      this.issue = ''
      this.issueFor = change.serverName
      try {
        await session.control(change)
      } catch (error) {
        if (current())
          this.issue = unsupported(error)
            ? 'unsupported'
            : change.subtype === 'mcp_toggle'
              ? 'toggle'
              : 'reconnect'
      }
    }
    try {
      if (!current()) return
      const response = await session.control({ subtype: 'mcp_status' }, undefined, 10000)
      if (!current()) return
      if (!Array.isArray(response?.mcpServers)) throw new Error('Invalid MCP status')
      const rows = serverRows(response.mcpServers)
      this.servers = rows
      session.mcp = rows
      this.stale = false
      if (!change) this.issue = ''
      if (!change || !rows.some((row) => row.name === this.issueFor)) this.issueFor = ''
      if (change?.subtype === 'mcp_toggle' && !this.issue) {
        const server = rows.find((row) => row.name === change.serverName)
        if (!server || server.status === 'unknown' || (server.status !== 'disabled') !== change.enabled)
          this.issue = 'toggle'
      }
    } catch (error) {
      if (!current()) return
      this.stale = true
      this.issueFor = change?.serverName || ''
      this.issue = unsupported(error) ? 'unsupported' : 'status'
    } finally {
      if (McpList.pending.get(session) === this) McpList.pending.delete(session)
      if (current()) {
        this.refreshing = false
        this.changing = undefined
      }
    }
  }
}
