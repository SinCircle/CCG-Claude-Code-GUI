import { render } from 'svelte/server'
import { describe, expect, it, vi } from 'vitest'
import Activity from './Activity.svelte'
import Tool from './Tool.svelte'
import ToolInput from './ToolInput.svelte'
import { toolHeading } from './detail'
import { Feed, type Action, type Group } from './feed'
import type { ReplyState } from '../replyState.svelte'

vi.mock('../session.svelte', () => ({ ui: { app: { workflows: [], lang: 'en' } } }))
// Import only the icons used here instead of compiling the entire Lucide catalog in SSR.
vi.mock('lucide-svelte', async () => ({
  ChevronDown: (await import('lucide-svelte/icons/chevron-down')).default,
  ChevronRight: (await import('lucide-svelte/icons/chevron-right')).default,
  PanelRightOpen: (await import('lucide-svelte/icons/panel-right-open')).default,
  Terminal: (await import('lucide-svelte/icons/terminal')).default,
  WrapText: (await import('lucide-svelte/icons/wrap-text')).default,
  Ban: (await import('lucide-svelte/icons/ban')).default,
  Circle: (await import('lucide-svelte/icons/circle')).default,
  History: (await import('lucide-svelte/icons/history')).default,
  LoaderCircle: (await import('lucide-svelte/icons/loader-circle')).default,
  Pause: (await import('lucide-svelte/icons/pause')).default,
  RotateCcw: (await import('lucide-svelte/icons/rotate-ccw')).default,
  SkipForward: (await import('lucide-svelte/icons/skip-forward')).default,
  TriangleAlert: (await import('lucide-svelte/icons/triangle-alert')).default,
  Check: (await import('lucide-svelte/icons/check')).default,
  Copy: (await import('lucide-svelte/icons/copy')).default,
  X: (await import('lucide-svelte/icons/x')).default,
}))

function show(name: string, input: object, review = false) {
  const item: Action = { name, input, depth: 0, role: 'tool' }
  const inline = toolHeading(item, input, 'en').field
  return render(ToolInput, { props: { item, lang: 'en', review, inline } }).body
}

describe('tool visibility', () => {
  it('previews one zoomable image after a successful Read and folds it with the group', () => {
    const input = { file_path: 'assets/样图.PNG' }
    const call = { type: 'tool_use', id: 'r', name: 'Read', input }
    const source = { type: 'base64', media_type: 'image/png', data: 'AQID' }
    const content = [
      { type: 'image', source },
      { type: 'text', text: '640 × 320' },
    ]
    const result = { type: 'tool_result', tool_use_id: 'r', content }
    function activity(receipt?: object, open = false, live = true, status?: ReplyState) {
      const events = [{ type: 'assistant', message: { content: [call] } }]
      const rows = new Feed().update(
        receipt ? [...events, { type: 'user', message: { content: [receipt] } }] : events,
      )
      return render(Activity, {
        props: {
          group: rows[0] as Group,
          lang: 'zh',
          cwd: 'D:/demo',
          embedded: true,
          open,
          live,
          status,
          toggle: () => {},
        },
      }).body
    }
    expect(activity()).not.toContain('preview-frame')
    expect(activity({ ...result, is_error: true })).not.toContain('preview-frame')
    const compact = activity(result)
    expect(compact).toContain('preview-frame')
    expect(compact).toContain('data-zoomable')
    expect(compact).toContain('data-file-path="D:/demo/assets/样图.PNG"')
    expect(compact.match(/src="data:image\/png;base64,AQID"/g)).toHaveLength(1)
    expect(compact).not.toContain('640 × 320')
    expect(compact).not.toContain('tool-row')
    const expanded = activity(result, true)
    expect(expanded).toContain('tool-row')
    expect(expanded).toContain('样图.PNG')
    expect(expanded).not.toMatch(/preview-frame|data-zoomable|640 × 320/)

    expect(activity(result, false, true, { kind: 'approval', label: '等待授权' })).not.toContain(
      'preview-frame',
    )
    expect(activity(result, false, false)).not.toContain('data-zoomable')
    expect(activity(result, true, false)).toContain('tool-row')
    input.file_path = 'manual.pdf'
    expect(activity(result)).not.toContain('preview-frame')
    input.file_path = 'https://example.org/photo.png'
    expect(activity(result)).not.toContain('data-file-path')
  })
  it('keeps memory note names compact and the full path available on inspection', () => {
    const file_path = 'C:/Users/me/.claude/projects/D--demo/memory/MEMORY.md'
    const item: Action = {
      role: 'tool',
      depth: 0,
      name: 'Edit',
      input: { file_path, old_string: 'old', new_string: 'next' },
    }
    const row = render(Tool, { props: { item, lang: 'en', cwd: 'D:/demo' } }).body
    expect(row).toContain('data-tool="Memory"')
    expect(row).toContain('title="' + file_path + '"')
    expect(row.replace(/<[^>]+>/g, '').trim()).toMatch(/^Edit\s*MEMORY\.md$/)
    const live = render(Activity, {
      props: {
        group: { key: 1, kind: 'group', actions: [item] },
        lang: 'en',
        cwd: 'D:/demo',
        embedded: true,
        open: false,
        live: true,
        toggle: () => {},
      },
    }).body
    expect(live).toContain('data-tool="Memory"')
    expect(live).toContain('preview-frame')
    expect(live).toContain('Editing')
    expect(live).toContain('next')
  })
  it('stops the tool animation on receipt and gives priority to required actions', () => {
    const item: Action = {
      role: 'tool',
      name: 'Read',
      depth: 0,
      done: false,
      input: { file_path: 'D:/private/a.ts' },
    }
    const activity = (status?: ReplyState, live = true) =>
      render(Activity, {
        props: {
          group: {
            key: 1,
            kind: 'group',
            actions: [item, { role: 'thought', depth: 0, name: 'Thinking' }],
          },
          cwd: 'D:/repo',
          lang: 'en',
          embedded: true,
          open: false,
          live,
          status,
          toggle: () => {},
        },
      }).body
    expect(activity()).toMatch(/class="[^"]*tool-icon[^"]*active/)
    item.done = true
    const body = activity()
    expect(body).toContain('Read a.ts')
    expect(body).toContain('data-tool="Read"')
    expect(body).not.toMatch(/class="[^"]*tool-icon[^"]*active/)
    expect(body).not.toMatch(/Working|Thinking|private|Reading/)
    for (const status of [
      { kind: 'approval', label: 'Waiting for you' },
      { kind: 'retry', label: 'Retrying 1 Rate limited' },
    ] as const) {
      expect(activity(status)).toContain(status.label)
      expect(activity(status)).not.toContain('Read a.ts')
    }
    const compact = activity({ kind: 'compacting', label: 'Compacting…' })
    expect(compact).toContain('Compacting…')
    expect(compact).toContain('<img')
    expect(compact).not.toContain('tool-icon')
    expect(activity({ kind: 'retry', label: 'Retrying' })).toContain('data-tool="Retry"')
    expect(activity(undefined, false)).toContain('Read 1 file')
  })
  it.each([false, true])(
    'keeps the active write in the list and its preview outside it (open=%s)',
    (open) => {
      const item: Action = {
        name: 'Write',
        depth: 0,
        role: 'tool',
        input: { file_path: 'src/example.ts' },
      }
      function activity(action: Action, live = true) {
        const { body } = render(Activity, {
          props: {
            group: { key: 1, kind: 'group', actions: [action] },
            cwd: 'D:\\project',
            lang: 'en',
            embedded: true,
            open,
            live,
            toggle: () => {},
          },
        })
        const [summary, details] = body.split('</button>', 2)
        if (live) {
          expect(summary.replace(/<[^>]+>/g, '').match(/example\.ts/g)).toHaveLength(1)
          expect(summary.match(/data-tool="Write"/g)).toHaveLength(1)
        }
        if (open) {
          expect(details).toContain('tool-row')
          expect(details.replace(/<[^>]+>/g, '').match(/example\.ts/g)).toHaveLength(1)
          expect(body).not.toMatch(/preview-frame|changes compact/)
        } else expect(body).not.toContain('tool-row')
        return body
      }
      expect(activity(item)).not.toContain('preview-head')
      const preview = activity({ ...item, partial: '{"content":"draft' })
      expect(preview.includes('preview-frame')).toBe(!open)
      expect(preview).toMatch(/Writing [\s\S]*?<bdi[^>]*>example\.ts<\/bdi>/)
      expect(preview).toContain('title="D:\\project\\src\\example.ts"')
      const complete = { ...item, done: true, input: { file_path: 'src/example.ts', content: 'draft' } }
      expect(activity(complete)).toMatch(/Wrote [\s\S]*?<bdi[^>]*>example\.ts<\/bdi>/)
      if (open) expect(activity(complete, false)).toContain('src/example.ts')
    },
  )

  it.each(['en', 'zh'] as const)('shows just the filename beside the write icon in %s', (lang) => {
    const filename = 'project-performance-investigation.md'
    const item: Action = {
      role: 'tool',
      depth: 0,
      name: 'Write',
      done: true,
      input: { file_path: 'D:/project/' + filename, content: 'report' },
    }
    const row = render(Tool, { props: { item, lang, cwd: 'D:/project' } }).body
    expect(row).toContain('data-tool="Write"')
    expect(row).toContain('aria-label="' + (lang === 'zh' ? '写入' : 'Write') + ' ' + filename + '"')
    expect(row.replace(/<[^>]+>/g, '').trim()).toBe(filename)
  })
  it('hides workflow bookkeeping from history and keeps it in the permission review', () => {
    const saved = {
      scriptPath: 'C:/demo/.claude/projects/demo/workflows/scripts/research-wf_123456.js',
      resumeFromRunId: 'wf_567812',
    }
    expect(show('Workflow', saved)).not.toMatch(/wf_|scripts|Resume from run/)
    const review = show('Workflow', saved, true)
    expect(review).toContain(saved.scriptPath)
    expect(review).toContain(saved.resumeFromRunId)
    const inline = { script: 'export const meta = { name: "research" }; const runQuery = true' }
    expect(show('Workflow', inline)).not.toContain('runQuery')
    expect(show('Workflow', inline, true)).toContain('runQuery')
  })

  it('keeps an expanded shell command readable without repeating telemetry', () => {
    const data = { description: 'Check the output', command: 'git status', timeout: 50000 }
    expect(show('Bash', data)).toContain('git status')
    expect(show('Bash', data)).not.toMatch(/50000|Check the output/)
    expect(show('Bash', data, true)).toContain('50000')
  })

  it('keeps the original path as a tooltip and restores it in the expanded heading', () => {
    const cwd = 'D:\\project'
    const input = { file_path: cwd + '\\src\\文件.ts', offset: 17, limit: 24 }
    const item: Action = { name: 'Read', input, depth: 0, role: 'tool' }
    const row = render(Tool, { props: { item, lang: 'en', cwd } }).body
    expect(row).toContain('line fold-toggle')
    expect(row).toContain('aria-expanded="false"')
    expect(row).toContain('title="' + input.file_path + '"')
    expect(row).toContain('src/文件.ts')
    expect(toolHeading(item, input, 'en', cwd).text).toBe(input.file_path)
    const body = show('Read', input)
    expect(body).not.toContain(input.file_path)
    expect(body).toContain('Offset')
    expect(body).toContain('Limit')
    expect(show('Read', input, true)).toContain(input.file_path)
  })

  it.each(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])(
    'keeps the %s diff without another path',
    (name) => {
      const path = 'D:/work/example.txt'
      const edit = { old_string: 'before', new_string: 'after' }
      const input =
        name === 'NotebookEdit'
          ? { notebook_path: path, new_source: 'after' }
          : {
              file_path: path,
              ...(name === 'Write'
                ? { content: 'after' }
                : name === 'MultiEdit'
                  ? { edits: [edit] }
                  : edit),
            }
      const body = show(name, input)
      expect(body).not.toContain(path)
      const code = [...body.matchAll(/<code\b[^>]*>(.*?)<\/code>/gs)].map((m) =>
        m[1].replace(/<[^>]+>/g, ''),
      )
      expect(code).toEqual(name === 'Edit' || name === 'MultiEdit' ? ['before', 'after'] : ['after'])
      expect(show(name, input, true)).toContain(path)
    },
  )

  it.each(['Bash', 'PowerShell', 'Monitor'])(
    'expands %s inline only without a distinct explanation',
    (name) => {
      const command = 'echo hello\necho next'
      const item: Action = { name, depth: 0, role: 'tool' }
      for (const input of [{ command }, { command, description: ' ' + command + ' ' }]) {
        const title = toolHeading(item, input, 'en')
        expect(title.summary).not.toContain('echo')
        expect(title.text).toBe(command)
        expect(show(name, input)).not.toContain(command)
        expect(show(name, input, true)).toContain(command)
      }
      const input = { command, description: 'echo hello' }
      expect(toolHeading(item, input, 'en').text).toBe(input.description)
      expect(show(name, input)).toContain(command)
    },
  )

  it.each([
    ['Glob', 'pattern'],
    ['Grep', 'pattern'],
    ['WebSearch', 'query'],
    ['WebFetch', 'url'],
    ['Agent', 'prompt'],
    ['Task', 'description'],
    ['TaskCreate', 'subject'],
  ])('retains full %s input once even when the first line is abbreviated', (name, field) => {
    const text = 'x'.repeat(450) + '\nlast line'
    const input = { [field]: text }
    const heading = toolHeading({ name, depth: 0, role: 'tool' }, input, 'en')
    expect(heading.summary).toHaveLength(400)
    expect(heading.text).toBe(text)
    expect(show(name, input)).not.toContain('last line')
    expect(show(name, input, true)).toContain(text)
  })

  it('keeps independent search options and web instructions even if a value matches', () => {
    const grep = show('Grep', { pattern: 'src', path: 'src' })
    expect(grep).not.toContain('Pattern')
    expect(grep).toContain('Path')
    expect(grep).toContain('src')
    expect(show('WebFetch', { url: 'https://example.org', prompt: 'Read section 2' })).toContain(
      'Read section 2',
    )
  })
})
