// Test-only, no external dependencies. Run with --gui <path-to-ccg.exe>
// for a manual smoke test, or --server from the ignored Rust integration test.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  utimesSync,
  realpathSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const gui = process.argv[2] === '--gui'
if (!(gui && process.argv[3]) && process.argv[2] !== '--server') {
  throw new Error('Usage: node mock-api.mjs --gui <path-to-ccg.exe> | --server')
}
const base = mkdtempSync(join(tmpdir(), 'ccg-test-'))
const project = join(base, 'demo-project')
mkdirSync(project)
const cwd = realpathSync.native(project)

const sideAnswer = '不会。主任务会继续运行，你可以在这里单独追问。'

// Let the installed CLI launch and report the agents. The loopback model only
// responds to the three text-only prompts and the real completion notification.
const reviewWorkflow = `export const meta = {
  name: 'ccg-review',
  description: '核对会话恢复与滚动体验',
  phases: [
    { title: '分别检查', detail: '核对草稿与阅读位置' },
    { title: '汇总结论', detail: '合并两项检查结果' }
  ]
}
phase('分别检查')
const results = await parallel([
  () => agent('只判断示例：切换会话后原草稿仍在。', { label: '检查会话恢复' }),
  () => agent('只判断示例：新消息未改变阅读位置。', { label: '检查滚动位置' })
])
log('两项检查已完成')
phase('汇总结论')
return await agent('合并两条检查记录：' + results.join(' '), { label: '整理检查结果' })`

function messageText(message) {
  if (typeof message?.content === 'string') return message.content
  return (message?.content || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

async function nextBlock(messages) {
  // The CLI can merge a running user prompt and a side question into one turn.
  // Identify the native side request before checking for any main-task markers.
  const dialog = messages.filter((m) => m.role === 'user' || m.role === 'assistant')
  const last = dialog.at(-1)
  const prompt = last?.role === 'user' ? messageText(last) : ''
  if (gui && dialog.some((m) => messageText(m).includes('CCG_CHILD_PERMISSION'))) {
    const file_path = join(cwd, 'subtask-permission.txt')
    if (last.content?.some?.((b) => b.type === 'tool_result'))
      return { type: 'text', text: existsSync(file_path) ? 'Write accepted' : 'Child write denied' }
    return {
      type: 'tool_use',
      id: 'toolu_' + randomUUID(),
      name: 'Write',
      input: { file_path, content: 'requires permission' },
    }
  }
  if (gui && prompt.includes('CCG_PARENT_FOLLOWUP')) {
    const context = dialog.map(messageText).join('\n')
    const seen = context.match(/Inherited parent context/g)?.length
    return {
      type: 'text',
      text: seen === 1 ? 'Parent saw one report' : 'Parent report missing or duplicated',
    }
  }
  if (gui && prompt.includes('CCG_STEER_CANCEL')) {
    writeFileSync(join(cwd, 'cancelled-delivered'), prompt)
    return { type: 'text', text: 'Unexpected delivery' }
  }
  if (gui && prompt.includes('CCG_STEER_NOW')) {
    return { type: 'text', text: 'Received waiting messages' }
  }
  if (gui && prompt.includes('CCG_SUBTASK_CHECK')) {
    const inherited = dialog.slice(0, -1).some((m) => messageText(m).includes('CCG_STEER_HOLD'))
    await delay(900)
    return { type: 'text', text: inherited ? 'Inherited parent context' : 'Missing context' }
  }
  if (gui && prompt.includes('CCG_STEER_HOLD')) {
    return { type: 'text', text: 'Waiting for steering input' }
  }
  if (gui && prompt.includes('CCG_AFTER_STOP')) return { type: 'text', text: 'Independent request' }
  if (gui && dialog.some((m) => messageText(m).includes('CCG_CONTINUE_TEST'))) {
    const resume = prompt.includes('Continue from where you left off.')
    if (resume && dialog.some((m) => messageText(m).includes('CCG_CONTINUE_TEST_saved'))) {
      return {
        type: 'tool_use',
        id: 'toolu_' + randomUUID(),
        name: 'Read',
        input: { file_path: join(cwd, 'resume.md') },
      }
    }
    if (resume || last?.content?.some?.((b) => b.type === 'tool_result'))
      return { type: 'text', text: 'CCG resumed successfully' }
    return { type: 'text', text: 'CCG partial reply ' + 'streaming '.repeat(90) }
  }
  if (gui && prompt.includes('CCG_DOCUMENT_TEST')) {
    // Only the document suite creates docs/. Exercise explicit file links and inline images.
    const docs = join(cwd, 'docs')
    const lines = readdirSync(docs).map((name) => {
      const path = join(docs, name)
      if (path.endsWith('.png')) return '- ![](<' + path + '>)'
      return '- [' + name + '](<' + path + '>)'
    })
    return {
      type: 'text',
      text: '17/18（6.3 刚发布）、capture.bin、`review notes.md`。\n\n' + lines.join('\n'),
    }
  }
  if (gui && prompt.includes('CCG_LATE_DESTINATION_TEST')) {
    return {
      type: 'tool_use',
      id: 'toolu_' + randomUUID(),
      name: 'Write',
      input: {
        content: '// Streaming before the destination\n'.repeat(4100),
        file_path: join(cwd, 'late-destination.ts'),
      },
    }
  }
  if (gui && prompt.includes('CCG_PREVIEW_TEST')) {
    return {
      type: 'tool_use',
      id: 'toolu_' + randomUUID(),
      name: 'Write',
      input: {
        file_path: join(cwd, 'project-preview.ts'),
        content: Array.from({ length: 32 }, (_, i) => '// Step ' + (i + 1)).join('\n'),
      },
    }
  }
  if (gui && prompt.includes('CCG_STABLE_STREAM_TEST')) {
    return {
      type: 'text',
      text:
        '先检查公式 $x^2+y^2$。\n\n```js\nconst version = 42\n```\n\n' +
        '在保留已完成段落的同时继续输出后文。'.repeat(18) +
        '流式输出已完成。',
    }
  }
  if (messageText(dialog[0] || {}).includes('CCG_SKILL_TEST')) {
    if (JSON.stringify(dialog).includes('CCG_PRIVATE_SKILL_BODY'))
      return { type: 'text', text: '测试技能已加载。' }
    if (dialog.some((m) => m.content?.some?.((block) => block.name === 'Skill')))
      return { type: 'text', text: 'Skill load failed.' }
    return {
      type: 'tool_use',
      id: 'toolu_' + randomUUID(),
      name: 'Skill',
      input: { skill: 'ccg-sample' },
    }
  }
  if (prompt.includes('This is a side question from the user')) {
    const question = prompt.split('</system-reminder>').at(-1)
    if (question.includes('CCG_SIDE_NEXT')) {
      const remembered =
        dialog.at(-3)?.role === 'user' &&
        messageText(dialog.at(-3)).includes('CCG_SIDE_TEST') &&
        dialog.at(-2)?.role === 'assistant' &&
        messageText(dialog.at(-2)).trim() === sideAnswer
      return {
        type: 'text',
        text: remembered ? '记得。你刚才问的是，侧问会不会打断主任务。' : '未收到上次侧问的完整记录。',
      }
    }
    if (question.includes('这个判断会不会影响向上翻阅历史'))
      return {
        type: 'text',
        text: '不会。你向上翻阅时，新的回复会留在底部，当前的阅读位置保持不变。\n\n点一下向下箭头，就可以重新跟随最新消息。',
      }
    if (question.includes('CCG_SIDE_TEST')) return { type: 'text', text: sideAnswer }
    return { type: 'text', text: '这是当前问题的独立回答。' }
  }
  if (gui && prompt.includes('CCG_PARKED_TEST')) {
    // Complete only after the UI confirms a different conversation owns focus.
    const ready = join(cwd, 'parked-chat-ready')
    for (let i = 0; i < 400 && !existsSync(ready); i++) await delay(50)
    return { type: 'text', text: '主任务已完成，测试记录已经整理好了。' }
  }
  if (prompt.includes('CCG_SLOW_TEST') || prompt.includes('可以再检查一下滚动条的边缘吗')) {
    await delay(4000)
    return { type: 'text', text: '主任务已完成，测试记录已经整理好了。' }
  }
  if (prompt.includes('整理一下本次改动的交互细节')) {
    await delay(12200)
    return { type: 'text', text: '这次改动保留了阅读位置，也让工具列表可以按需展开。' }
  }
  if (prompt.includes('<task-notification>') && prompt.includes('本地预览已就绪')) {
    return { type: 'text', text: '预览服务已经就绪。' }
  }
  if (prompt.includes('<task-notification>') && prompt.includes('核对会话恢复与滚动体验')) {
    const passed = prompt.includes('<status>completed</status>') && prompt.includes('两项检查均通过。')
    return {
      type: 'text',
      text: passed ? '会话恢复和滚动位置已检查，两个场景均通过。' : '工作流未完成全部检查。',
    }
  }
  if (prompt.includes('只判断示例：切换会话后原草稿仍在')) {
    // Keep both agents active long enough for the desktop to observe their shared animation.
    await delay(3200)
    return { type: 'text', text: '草稿恢复正常。' }
  }
  if (prompt.includes('只判断示例：新消息未改变阅读位置')) {
    await delay(3900)
    return { type: 'text', text: '阅读位置保持不变。' }
  }
  if (prompt.includes('合并两条检查记录：')) {
    await delay(3100)
    const complete = prompt.includes('草稿恢复正常。') && prompt.includes('阅读位置保持不变。')
    return { type: 'text', text: complete ? '两项检查均通过。' : '缺少检查记录。' }
  }

  const turns = [...messages].reverse()
  const i = turns.findIndex(
    (m) => m.role === 'user' && !JSON.stringify(m.content).includes('tool_result'),
  )
  const request = i >= 0 ? messageText(turns[i]) : ''
  const called = (name) =>
    turns
      .slice(0, i)
      .some(
        (m) =>
          m.role === 'assistant' &&
          m.content?.some?.((block) => block.type === 'tool_use' && block.name === name),
      )
  if (gui && request.includes('CCG_REVIEW_CASE')) {
    const file_path = join(cwd, 'export.ts')
    const calls = turns
      .slice(0, i)
      .flatMap((m) => m.content?.filter?.((b) => b.type === 'tool_use') || [])
    const steps = [
      ['Read', { file_path }],
      ['Edit', { file_path, old_string: 'initial', new_string: 'middle' }],
      ['Edit', { file_path, old_string: 'middle', new_string: 'final' }],
      ['Edit', { file_path, old_string: 'format-47', new_string: 'web-export' }],
      ['Write', { file_path: join(cwd, 'added.ts'), content: 'export const added = true\n' }],
    ]
    const next = steps[calls.length]
    if (next) return { type: 'tool_use', id: 'toolu_' + randomUUID(), name: next[0], input: next[1] }
    return { type: 'text', text: '青柠报表已经更新。' }
  }
  if (gui && request.includes('CCG_READ_IDLE_TEST')) {
    if (!called('Read')) {
      return {
        type: 'tool_use',
        id: 'toolu_' + randomUUID(),
        name: 'Read',
        input: { file_path: join(cwd, 'report.md') },
      }
    }
    await delay(16000)
    return { type: 'text', text: 'Report checked.' }
  }
  if (request.includes('CCG_WORKFLOW_TEST')) {
    if (!called('Workflow')) {
      return {
        type: 'tool_use',
        id: 'toolu_' + randomUUID(),
        name: 'Workflow',
        input: { script: reviewWorkflow },
      }
    }
    const result = last?.content?.find?.((part) => part.type === 'tool_result')
    return {
      type: 'text',
      text:
        result && !result.is_error ? '工作流已启动，我会等两项检查完成后汇总结果。' : '工作流未能启动。',
    }
  }
  if (request.includes('对比一下桌面和窄窗口的滚动表现')) {
    if (!called('Bash')) {
      return {
        type: 'tool_use',
        id: 'toolu_' + randomUUID(),
        name: 'Bash',
        input: { command: 'sleep 2 && echo SCROLL_READY', description: '核对不同窗口宽度下的滚动表现' },
      }
    }
    // Only succeed when the live CLI injected the follow-up alongside a real
    // tool result. A second turn, a local queue, or an aborted command fails.
    const result = last?.content?.find?.((part) => part.type === 'tool_result')
    const adjusted =
      result &&
      !result.is_error &&
      JSON.stringify(result.content).includes('SCROLL_READY') &&
      prompt.includes('先只看窄窗口，桌面版稍后再测')
    return {
      type: 'text',
      text: adjusted ? '已按新要求只检查窄窗口，滚动位置保持正常。' : '没有在工具执行期间收到调整。',
    }
  }
  if (request.includes('帮我留意一下预览服务的启动日志')) {
    if (!called('Monitor')) {
      return {
        type: 'tool_use',
        id: 'toolu_' + randomUUID(),
        name: 'Monitor',
        input: {
          command: 'sleep 1 && echo "本地预览已就绪" && sleep 12',
          description: '观察本地预览服务的启动日志',
        },
      }
    }
    return { type: 'text', text: '我会继续查看启动日志，有更新就告诉你。' }
  }
  if (i >= 0 && messageText(turns[i]).includes('帮我核对一下项目构建和测试结果')) {
    const calls = turns.slice(0, i).filter((m) => m.role === 'assistant').length
    if (calls) {
      // Leave a gap after each real tool result, before the next visible event.
      const result = last?.content?.find?.((part) => part.type === 'tool_result')
      const expected = calls === 1 ? 'BUILD_OK' : 'TESTS_OK'
      if (!result || result.is_error || !JSON.stringify(result.content).includes(expected)) {
        return { type: 'text', text: '没有收到预期的命令结果。' }
      }
      await delay(1500)
    }
    if (calls === 2) {
      return { type: 'text', text: '项目构建成功，自动化测试也全部通过。' }
    }
    return {
      type: 'tool_use',
      id: 'toolu_' + randomUUID(),
      name: 'Bash',
      input: {
        command: calls ? 'sleep 1 && echo TESTS_OK' : 'sleep 1 && echo BUILD_OK',
        description: calls ? '核对自动化测试结果' : '检查项目构建结果',
      },
    }
  }
  if (i >= 0 && JSON.stringify(turns[i].content).includes('CCG_TEST')) {
    const tools = turns.slice(0, i).filter((m) => m.role === 'assistant').length
    const id = 'toolu_' + randomUUID()
    if (!tools)
      return {
        type: 'tool_use',
        id,
        name: 'Write',
        input: {
          file_path: join(cwd, 'sample-' + id.slice(6, 14) + '.ts'),
          content: 'export function greet(name: string) {\n  return "Hello, " + name\n}\n',
        },
      }
    if (tools === 1)
      return {
        type: 'tool_use',
        id,
        name: 'AskUserQuestion',
        input: {
          questions: [
            {
              question: 'Which language?',
              header: 'Language',
              multiSelect: false,
              options: [
                { label: '中文', description: '简体中文' },
                { label: 'English', description: 'English' },
              ],
            },
          ],
        },
      }
  }
  return { type: 'text', text: '本地测试完成。\n\n**Claude Code** · Local test passed.' }
}

let retries = 0
async function handle(req, res) {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) body += chunk
  function reply(data) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  const path = req.url.split('?')[0]
  if (path === '/v1/messages/count_tokens') return reply({ input_tokens: 16 })
  if (path !== '/v1/messages') return reply({})
  const request = JSON.parse(body)
  const naming = request.output_config?.format?.schema?.properties?.title?.type === 'string'
  if (!naming && body.includes('CCG_RETRY_TEST') && retries++ < 1) {
    res.writeHead(529, { 'Content-Type': 'application/json', 'retry-after': '3' })
    return res.end(
      JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
    )
  }
  if (naming && body.includes('CCG_TITLE_TEST')) await delay(1200)
  const block = naming
    ? {
        type: 'text',
        text: JSON.stringify({ title: body.includes('CCG_TITLE_TEST') ? '优化 Markdown 渲染' : '' }),
      }
    : await nextBlock(request.messages || [])
  const tool = block.type === 'tool_use'
  const message = {
    id: 'msg_' + randomUUID(),
    type: 'message',
    role: 'assistant',
    content: [block],
    model: request.model,
    stop_reason: tool ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  }
  if (!request.stream) return reply(message)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  function send(type, data) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  }
  send('message_start', { message: { ...message, content: [], stop_reason: null } })
  send('content_block_start', {
    index: 0,
    content_block: tool ? { ...block, input: {} } : { ...block, text: '' },
  })
  const data = tool ? JSON.stringify(block.input) : block.text
  const late = gui && tool && block.input?.file_path === join(cwd, 'late-destination.ts')
  const split = late ? data.indexOf(',"file_path":') : 0
  const parts = late
    ? [...data.slice(0, split).match(/.{1,8192}/gs), data.slice(split, -5), data.slice(-5)]
    : data.match(/.{1,12}/gs)
  for (const part of parts) {
    if (gui) await delay(85)
    if (res.destroyed) return
    send('content_block_delta', {
      index: 0,
      delta: tool
        ? { type: 'input_json_delta', partial_json: part }
        : { type: 'text_delta', text: part },
    })
  }
  if (late) await delay(3500) // Observe the path before the canonical message arrives.
  if (data === 'Waiting for steering input') {
    for (let i = 0; i < 600 && !res.destroyed; i++) await delay(50)
    if (res.destroyed) return
  }
  send('content_block_stop', { index: 0 })
  send('message_delta', {
    delta: { stop_reason: message.stop_reason, stop_sequence: null },
    usage: message.usage,
  })
  send('message_stop')
  res.end()
}

const server = createServer((req, res) =>
  handle(req, res).catch(() => {
    res.writeHead(400)
    res.end()
  }),
)
server.listen(0, '127.0.0.1', () => {
  const endpoint = 'http://127.0.0.1:' + server.address().port
  if (!gui) {
    process.stdout.write(JSON.stringify({ cwd, endpoint }) + '\n')
    process.stdin.resume().on('end', () => server.close())
    return
  }
  // A temporary Claude profile for GUI coverage, including recent-session navigation.
  const config = join(base, '.claude')
  const fixtures = join(config, 'projects', 'ccg-test-fixtures')
  mkdirSync(fixtures, { recursive: true })
  const skill = join(config, 'skills', 'ccg-sample')
  mkdirSync(skill, { recursive: true })
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\ndescription: Local test skill\n---\n# Workflow authoring reference\nCCG_PRIVATE_SKILL_BODY\n',
  )
  writeFileSync(
    join(config, 'settings.json'),
    JSON.stringify({
      model: 'sonnet',
      modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'high' } },
      permissions: { defaultMode: 'default' },
      modelPicker: {
        options: [
          {
            model: 'ccg-local',
            label: 'gateway/custom/Local Model',
            description: 'Isolated test model',
          },
        ],
      },
    }),
  )
  writeFileSync(
    join(config, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      lastOnboardingVersion: '2.1.352',
      theme: 'dark',
    }),
  )
  for (const [i, title] of [
    '修复窗口恢复时的滚动位置',
    '工具调用分组与增量渲染',
    '优化长对话的加载速度',
    '统一暗色主题的代码高亮',
  ].entries()) {
    const sessionId = randomUUID(),
      path = join(fixtures, sessionId + '.jsonl')
    const when = new Date(Date.now() - [8, 92, 270, 1600][i] * 60000)
    function transcript(agentId) {
      const rows = []
      let parentUuid = null
      function row(role, content, at = when) {
        const uuid = randomUUID()
        rows.push(
          JSON.stringify({
            type: role,
            uuid,
            parentUuid,
            sessionId,
            ...(agentId && { agentId, isSidechain: true }),
            cwd,
            timestamp: at.toISOString(),
            message: { role, content },
          }),
        )
        parentUuid = uuid
      }
      function text(str) {
        row('assistant', [{ type: 'text', text: str }])
      }
      function tool(name, input, content, id = 'toolu_' + randomUUID()) {
        row('assistant', [{ type: 'tool_use', id, name, input }])
        row('user', [{ type: 'tool_result', tool_use_id: id, content }])
      }
      function save(file) {
        if (!agentId && i < 2)
          rows.push(JSON.stringify({ type: 'custom-title', sessionId, customTitle: title }))
        writeFileSync(file, rows.join('\n') + '\n')
        utimesSync(file, when, when)
      }
      return { row, text, tool, save }
    }
    const { row, text, tool, save } = transcript()
    if (i === 0) {
      const earlier = new Date(when.getTime() - 45 * 60000)
      row('user', '重新打开会话时能恢复草稿吗？', earlier)
      row('assistant', [{ type: 'text', text: '可以，草稿会跟随会话恢复。' }], earlier)
      row(
        'user',
        '新消息到达时，如果我在读前面的内容，能不能别跳回底部？我想自己决定什么时候跟上最新回复。',
      )
      text('我先检查消息列表的滚动逻辑，看看哪些地方会主动改变滚动位置。')
      tool('Read', { file_path: 'src/Chat.svelte' }, 'const threshold = 64')
      tool('Read', { file_path: 'src/Timeline.svelte' }, 'const threshold = 64')
      tool('Grep', { pattern: 'scrollTop' }, 'src/Chat.svelte:84')
      text('找到了。列表每次更新都会滚到底部。我会让它只在你本来就在底部时跟随新消息。')
      tool(
        'Edit',
        {
          file_path: 'src/Chat.svelte',
          old_string: 'scrollToBottom()',
          new_string: 'if (isNearBottom) scrollToBottom()',
        },
        'Updated successfully',
      )
      tool('Bash', { command: 'npm run test' }, '14 tests passed')
      text(
        '已在 `Chat.svelte` 中修复。现在向上翻阅时，页面会保持当前位置。点击底部的向下箭头，就能继续跟随新消息。\n\n**14 项测试全部通过**，包括流式回复与展开工具列表。',
      )
    } else {
      row('user', title)
    }
    if (i === 1) {
      const agentId = 'abc123def456'
      const children = join(fixtures, sessionId, 'subagents')
      mkdirSync(children, { recursive: true })
      text('我会让一个子代理查看测试记录，确认哪些交互已经覆盖。')
      tool(
        'Agent',
        { description: '整理测试记录', subagent_type: 'Explore', prompt: '查看测试' },
        '已完成\nagentId: ' + agentId + ' (for resuming...)',
        'a-call',
      )
      tool(
        'TodoWrite',
        {
          todos: [
            { content: '核对工具分组测试', status: 'completed', activeForm: '正在核对工具分组测试' },
            { content: '验证增量渲染', status: 'completed', activeForm: '正在验证增量渲染' },
            {
              content: '检查长会话滚动位置',
              status: 'in_progress',
              activeForm: '正在检查长会话滚动位置',
            },
            { content: '整理回归测试报告', status: 'pending', activeForm: '正在整理回归测试报告' },
          ],
        },
        'Todos have been modified successfully.',
      )
      text('工具分组和增量渲染都已通过测试。')
      const child = transcript(agentId)
      child.row('user', '查看测试')
      child.text('我先看一下最近一次测试的输出。')
      child.tool('Read', { file_path: 'reports/tests.txt' }, '工具分组 8 项通过，增量渲染 6 项通过。')
      child.text('共 14 项测试全部通过，其中工具分组 8 项，增量渲染 6 项。')
      child.save(join(children, 'agent-' + agentId + '.jsonl'))
    }
    save(path)
  }
  // Additional projects exercise the vertical rhythm of collapsed sidebar rows.
  for (const [i, name] of [
    'notes',
    'app',
    'shared',
    'gallery',
    'desktop',
    'docs',
    'examples',
  ].entries()) {
    const sessionId = randomUUID()
    const path = join(fixtures, sessionId + '.jsonl')
    const when = new Date(Date.now() - (3 + i) * 86400000)
    const folder = join(base, name)
    mkdirSync(folder)
    writeFileSync(
      path,
      JSON.stringify({
        type: 'user',
        uuid: randomUUID(),
        parentUuid: null,
        sessionId,
        cwd: folder,
        timestamp: when.toISOString(),
        message: { role: 'user', content: '整理 ' + name + ' 项目的文档' },
      }) + '\n',
    )
    utimesSync(path, when, when)
  }
  // Keep credentials, MCP definitions, app sessions and project hooks out of the test.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(PATHEXT|SystemRoot|ProgramFiles(\(x86\))?|COMSPEC|WINDIR|USERDOMAIN|USERNAME|ProgramData|OS|PROCESSOR_ARCHITECTURE|SYSTEMDRIVE)$/i.test(
        name,
      ),
    ),
  )
  Object.assign(env, {
    PATH: join(process.env.USERPROFILE, '.local', 'bin') + ';' + process.env.PATH,
    HOME: base,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    TEMP: base,
    TMP: base,
    CLAUDE_CONFIG_DIR: join(base, '.claude'),
    WEBVIEW2_USER_DATA_FOLDER: process.env.WEBVIEW2_USER_DATA_FOLDER || join(base, 'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,
    ANTHROPIC_BASE_URL: endpoint,
    ANTHROPIC_API_KEY: 'ccg-isolated-test',
    CCG_TEST_DISABLE_NOTIFICATIONS: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  })
  console.log(
    'Test folder:',
    cwd,
    '\nAPI:',
    endpoint,
    '\nEnter CCG_TEST for the Write + Question workflow.',
  )
  const child = spawn(resolve(process.argv[3]), ['--cwd', cwd], {
    cwd,
    env,
    stdio: 'inherit',
    windowsHide: true,
  })
  child.once('close', (code) => {
    server.close()
    process.exitCode = code || 0
  })
})
