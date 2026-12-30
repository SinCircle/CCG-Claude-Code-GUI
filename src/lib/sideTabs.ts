import {
  Activity,
  FileDiff,
  Info,
  ListChecks,
  MessageCirclePlus,
  Plug,
  UsersRound,
  Workflow,
} from 'lucide-svelte'
import { t } from './session.svelte'

export const icons = {
  review: FileDiff,
  question: MessageCirclePlus,
  agents: UsersRound,
  workflows: Workflow,
  tasks: ListChecks,
  monitor: Activity,
  status: Info,
  mcp: Plug,
}

export const labels = (testsOnly = false) => ({
  review: testsOnly ? t('测试记录', 'Test runs') : t('本轮改动', 'Changes'),
  document: t('文件预览', 'File preview'),
  question: t('侧聊', 'Side chat'),
  agents: t('子代理', 'Subagents'),
  workflows: t('工作流', 'Workflows'),
  tasks: t('任务', 'Tasks'),
  monitor: t('监控', 'Monitor'),
  status: t('会话信息', 'Session information'),
  mcp: t('MCP 服务器', 'MCP servers'),
})
