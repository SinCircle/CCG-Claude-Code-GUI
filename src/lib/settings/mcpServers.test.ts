import { expect, it, vi } from 'vitest'
import { McpList } from './mcpServers.svelte'

const serverName = 'plugin:Docs Reader'
const connected = { name: serverName, status: 'connected' }
const disabled = { name: serverName, status: 'disabled' }
const toggle = { subtype: 'mcp_toggle', serverName, enabled: false } as const
const reconnect = { subtype: 'mcp_reconnect', serverName } as const
const response = (...mcpServers: unknown[]) => ({ mcpServers })

function setup() {
  const control = vi.fn().mockResolvedValue(response(connected))
  const session = { mcp: [connected], status: 'ready' as const, generation: 4, control }
  const list = new McpList(session)
  return { session, list, control }
}

it('keeps only display fields and deduplicates names in the shared snapshot', async () => {
  const { session, list, control } = setup()
  const secret = 'https://test.invalid/?token=private'
  control.mockResolvedValueOnce(
    response(
      null,
      disabled,
      {
        ...connected,
        config: { url: secret },
        error: secret,
        tools: [null, {}, { name: 'lookup', description: secret, _meta: { url: secret } }],
      },
      { name: 'future', status: 'unexpected' },
    ),
  )
  await list.refresh()
  expect(list.servers).toEqual([
    { ...connected, tools: [{ name: 'lookup' }] },
    { name: 'future', status: 'unknown' },
  ])
  expect(session.mcp).toEqual(list.servers)
})

it('preserves exact server keys and confirms changes with a status read', async () => {
  const { list, control } = setup()
  await list.refresh()
  control.mockResolvedValueOnce(undefined).mockResolvedValueOnce(response(disabled))
  const pending = list.refresh(toggle)
  await list.refresh(reconnect)
  await pending
  expect(control.mock.calls.map(([request]) => request)).toEqual([
    { subtype: 'mcp_status' },
    toggle,
    { subtype: 'mcp_status' },
  ])
  expect(list.servers).toEqual([disabled])
  expect(list.issue).toBe('')
  control.mockResolvedValueOnce(undefined).mockResolvedValueOnce(response(disabled))
  await list.refresh({ ...toggle, enabled: true })
  expect(list.issue).toBe('toggle')
  expect(list.servers).toEqual([disabled])
})

it('retains the list after an unsupported action or unreadable status and retries safely', async () => {
  const { list, control } = setup()
  await list.refresh()
  control.mockRejectedValueOnce('Unknown control request: mcp_reconnect')
  await list.refresh(reconnect)
  expect(list.issue).toBe('unsupported')
  expect(list.servers).toEqual([connected])
  control.mockResolvedValueOnce({})
  await list.refresh()
  expect(list.stale).toBe(true)
  expect(list.issue).toBe('status')
  expect(list.servers).toEqual([connected])
  control.mockClear()
  await list.refresh(toggle)
  expect(control).not.toHaveBeenCalled()
  await list.refresh()
  expect(list.stale).toBe(false)
  expect(list.issue).toBe('')
})

it('ignores late replies from another connection or a closed settings page', async () => {
  const { list, session, control } = setup()
  await list.refresh()
  const request = list.refresh(reconnect)
  session.generation++
  await request
  expect(control).toHaveBeenCalledTimes(2)
  const other = new McpList(session)
  control.mockResolvedValueOnce(response(disabled))
  const read = other.refresh()
  other.dispose()
  await read
  expect(session.mcp).toEqual([connected])
})

it('joins a change still in flight when returning to the page', async () => {
  const { list, session, control } = setup()
  await list.refresh()
  control.mockResolvedValueOnce(undefined).mockResolvedValueOnce(response(disabled))
  const change = list.refresh(toggle)
  list.dispose()
  const reopened = McpList.open(session)
  expect(reopened.changing).toEqual(toggle)
  await reopened.refresh()
  await change
  expect(reopened.servers).toEqual([disabled])
  expect(control).toHaveBeenCalledTimes(3)
})

it('prevents a pending background status reply from undoing a newer change', async () => {
  const { list, control } = setup()
  await list.refresh()
  let finish!: (value: unknown) => void
  control.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  const read = list.refresh(undefined, true)
  expect(list.refreshing).toBe(false)
  control.mockResolvedValueOnce(undefined).mockResolvedValueOnce(response(disabled))
  await list.refresh(toggle)
  finish(response(connected))
  await read
  expect(list.servers).toEqual([disabled])
})
