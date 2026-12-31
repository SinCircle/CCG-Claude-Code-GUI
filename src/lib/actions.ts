import { t } from './session.svelte'
export const builtin = () =>
  [
    ['btw', t('在侧聊中提问', 'Ask a side question')],
    ['subtask', t('带着当前上下文启动后台子代理', 'Start a background subagent with this context')],
    ['agents', t('查看子代理', 'View subagents')],
    ['workflows', t('查看工作流和阶段进度', 'View workflows and phases')],
    ['tasks', t('查看任务和后台命令', 'View tasks and background commands')],
    ['monitor', t('查看监控输出', 'View monitor output')],
    ['resume', t('恢复历史会话', 'Resume a conversation')],
    ['model', t('切换模型', 'Switch model')],
    ['effort', t('切换推理强度', 'Change effort')],
    ['plan', t('进入计划模式', 'Enter plan mode')],
    ['permissions', t('切换权限模式', 'Change permission mode')],
    ['compact', t('压缩上下文', 'Compact context')],
    ['context', t('分析上下文占用', 'Inspect context')],
    ['rewind', t('回退对话或文件', 'Rewind conversation or files')],
    ['fork', t('下一条消息从这里开启新分支', 'Start a branch with your next message')],
    ['branch', t('从这里创建分支', 'Branch from this point')],
    ['new', t('新建会话', 'New conversation')],
    ['clear', t('在当前项目重新开始', 'Start over in this project')],
    ['cost', t('用量和费用', 'Usage and cost')],
    ['mcp', t('查看 MCP 服务器', 'MCP servers')],
    ['plugin', t('管理插件和 Mod', 'Manage plugins and mods')],
    ['hooks', t('管理 Hook 和触发事件', 'Manage hooks and events')],
    ['status', t('会话信息', 'Session information')],
    ['config', t('界面设置', 'Appearance and language')],
    ['help', t('查看 Claude Code 命令和技能', 'Discover Claude Code commands and skills')],
  ].map(([name, description]) => ({ name, description }))
export const permissions = () => [
  ['default', t('默认权限', 'Default'), t('执行受限操作前询问', 'Ask before restricted actions')],
  [
    'acceptEdits',
    t('接受编辑', 'Accept edits'),
    t('自动接受文件编辑', 'Allow file edits automatically'),
  ],
  ['plan', t('计划模式', 'Plan mode'), t('先研究与规划', 'Explore and plan first')],
  ['auto', t('自动判断', 'Auto'), t('由 Claude Code 评估操作', 'Let Claude Code classify actions')],
  ['dontAsk', t('不询问', 'Don’t ask'), t('拒绝未授权操作', 'Deny unapproved actions')],
  [
    'bypassPermissions',
    t('绕过权限', 'Bypass permissions'),
    t('跳过权限检查，风险较高', 'Skip permission checks, high risk'),
  ],
]
export const levels = (): Record<string, string> => ({
  low: t('低', 'Low'),
  medium: t('中', 'Medium'),
  high: t('高', 'High'),
  xhigh: t('极高', 'Extra high'),
  max: t('最高', 'Max'),
  ultracode: 'Ultracode',
})
