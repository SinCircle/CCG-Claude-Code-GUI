# CCG · Claude Code GUI

**用你已经装好的 Claude Code，在 Windows 上读对话、看改动、管理后台任务。**

CCG 把连续的工具调用收在一行里。写文件时直接看差异，结束后只保留用时和答复。需要核对细节时，展开就能看到执行过的命令、读取的文件和工具输出。

[下载 Windows x64](https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/latest) · [使用手册](docs/usage.md) · [开发与测试](docs/development.md) · [反馈问题](https://github.com/SinCircle/CCG-Claude-Code-GUI/issues)

![CCG 在同一个窗口中展示项目历史、折叠的工具记录和最终答复。截图使用演示会话。](docs/ccg.png)

## 快速开始

1. 在 Windows x64 上准备好 WebView2 和原生 Claude Code。先在终端运行 `claude`，确认能正常使用。
2. 从 [Releases](https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/latest) 下载名称以 `Windows-x64.zip` 结尾的压缩包，完整解压。
3. 直接运行 `ccg.exe`，从历史记录继续会话，或选一个项目新建对话。

**可选安装**　双击 `Install.cmd`，为当前用户添加开始菜单、终端命令和文件夹右键菜单。用 `Uninstall.cmd` 移除安装，保留 Claude Code 和会话历史。已安装的用户更新前请按 `Ctrl+Q` 完全退出。

```powershell
ccg                 # 在当前目录打开
ccg -c              # 继续最近一次会话
ccg -r              # 浏览当前目录的会话
ccg --global        # 查看所有项目的历史
```

## 在一个窗口里工作

| 场景 | 操作 |
| --- | --- |
| 边执行边补充要求 | 直接按 Enter 追加指令，Ctrl+Enter 排队。Esc 可中断，空输入时双按 Esc 打开回退 |
| 检查改动 | Ctrl+O 展开工具记录。点击文件名在右侧查看代码、Markdown、图片、PDF 或 DOCX 正文 |
| 追问一个细节 | Ctrl+B 打开侧聊。支持的 CLI 可用 `/btw` 发起原生侧问 |
| 跟进后台工作 | 从输入框上方查看工作流、子代理、任务和监控。关闭窗口后留在托盘，Ctrl+Q 完全退出 |
| 切换项目 | Ctrl+H 打开历史，Ctrl+K 搜索。可按项目或最近使用排序，切换时保留草稿 |
| 调整偏好 | Ctrl+, 打开设置。支持简体中文、English、浅色和深色主题 |

## 与 Claude Code 的关系

CCG 是独立开发的非官方客户端，直接调用本机的 `claude.exe`，不捆绑另一份 CLI。模型、推理强度、权限、命令和历史记录都与本机 Claude Code 联动。具体功能取决于 CLI 版本、账户和项目设置。

- 只打开全局历史时从本机读取记录。发送消息、侧聊和自动生成标题可能产生模型用量。
- 请只信任你了解的项目。项目中的钩子和 MCP 配置可能随 CLI 启动而运行。
- 设置中的「更新内核」会更新本机 Claude Code。CCG 自身的版本通过 Releases 发布。

## 从源码构建

使用 Node.js 24、Rust stable MSVC 和带 Windows SDK 的 Visual Studio C++ 构建工具。在项目根目录运行以下命令。

```powershell
npm ci
npm run check
npm test
npm run desktop
```

单文件程序输出到 `release/`，发行包和 SHA-256 校验值输出到 `artifacts/`。更多测试与模块位置见[开发说明](docs/development.md)。

Claude 与 Claude Code 为 Anthropic 的产品。界面标识来自 [Claude 官方资源](https://platform.claude.com/docs/en/manage-claude/oauth-apps/buttons#logo-file)，运行指示动画来自 [Claude Code Action](https://github.com/anthropics/claude-code-action/blob/main/src/github/operations/comments/common.ts#L3-L4)。本项目未获 Anthropic 官方背书。
