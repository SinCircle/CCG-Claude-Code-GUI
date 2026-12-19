<p align="center">
  <img src="src-tauri/icons/icon.png" width="88" height="88" alt="CCG">
</p>

<h1 align="center">CCG</h1>

<p align="center">面向 Windows 的 Claude Code 图形客户端。</p>

<p align="center">
  <a href="https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/latest"><img src="https://img.shields.io/github/v/release/SinCircle/CCG-Claude-Code-GUI?style=flat-square&amp;color=3878df" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Windows-x64-555f72?style=flat-square" alt="Windows x64">
</p>

<p align="center">
  <a href="https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/download/v0.4.12/CCG-0.4.12-Windows-x64.zip"><strong>下载 Windows 版</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#功能说明">功能说明</a> ·
  <a href="docs/CHANGELOG.md">更新记录</a> ·
  <a href="docs/development.md">编译说明</a>
</p>

## 快速开始

CCG 直接调用本机的 Claude Code，沿用现有账户、模型配置和会话历史。支持 Windows x64，需安装 Microsoft Edge WebView2 Runtime。

1. 在终端运行 `claude`，确认本机已安装并配置 Windows 原生版 Claude Code。
2. 下载 [CCG-0.4.12-Windows-x64.zip](https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/download/v0.4.12/CCG-0.4.12-Windows-x64.zip)，解压后双击 `ccg.exe`。
3. 从历史记录恢复会话，或选择项目目录并新建会话。按 <kbd>Ctrl</kbd> + <kbd>,</kbd> 可设置界面语言和主题。

> 关闭窗口后，后台任务继续运行。按 <kbd>Ctrl</kbd> + <kbd>Q</kbd> 可完全退出程序。

<details>
<summary><strong>安装到当前用户目录</strong></summary>

双击 `Install.cmd` 将程序安装至 `%LOCALAPPDATA%\Programs\CCG`，同时添加开始菜单快捷方式、终端命令和资源管理器右键菜单。安装后请重新打开终端。

| 命令 | 说明 |
| --- | --- |
| `ccg` | 首次启动时打开当前目录，已运行时唤回窗口 |
| `ccg -c` | 继续当前目录最近一次会话 |
| `ccg -r` | 查看当前目录的会话历史 |
| `ccg --global` | 查看所有项目的会话历史 |

更新或卸载前请完全退出 CCG。双击 `Uninstall.cmd` 卸载程序，保留 Claude Code、项目文件和会话历史。

</details>

## 0.4.12 更新

- 顶栏显示当前会话名称。自动标题生成前显示首条消息。
- 连续调用工具时，下一项操作的说明或文件名加载完整后，状态行再切换。
- 每轮结束后，工具调用和中间回复折叠为一条用时记录。展开可查看明细。
- 文件预览支持平滑展开和收起。Claude Code 记忆文件使用独立图标。

[完整更新记录](docs/CHANGELOG.md)

## 功能说明

### 会话管理

所有项目在同一窗口中打开。左栏可按项目分组或按最近使用时间排序。切换会话时保留草稿、后台任务和待审批操作。未在前台查看的会话完成或需要操作时，程序会显示未读标记并发送系统通知。

### 工具调用与文件预览

相邻正文之间的工具调用合并显示。执行命令时显示操作说明，写入或编辑文件时显示文件名和实时差异。展开记录可查看命令、输出和文件改动。

输入 `@` 可在正文中引用文件。点击会话中的文件名可在右栏查看代码、Markdown、PDF、DOCX 正文和图片。代码默认显示行号和语法高亮，保留原有换行。

### 工作流与侧聊

输入框上方显示当前会话的子代理、任务、监控和工作流入口。工作流按阶段分组，所属子代理可在对应阶段内查看。

侧聊使用 Claude Code 的原生 `side_question` 功能，支持在主任务运行时单独提问。此功能需本机 CLI 支持。

### 键盘操作

| 操作 | 功能 |
| --- | --- |
| <kbd>Enter</kbd> | 发送消息，或向当前任务补充指令 |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | 将消息加入队列 |
| <kbd>Esc</kbd> | 关闭当前菜单、拒绝待审批请求或中断任务 |
| 连按两次 <kbd>Esc</kbd> | 空闲且输入框为空时打开回退菜单 |
| <kbd>Ctrl</kbd> + <kbd>O</kbd> | 展开或收起工具记录 |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> | 搜索会话 |
| <kbd>Ctrl</kbd> + <kbd>N</kbd> | 新建会话 |
| <kbd>Ctrl</kbd> + <kbd>H</kbd> | 显示或隐藏历史侧栏 |
| <kbd>Ctrl</kbd> + <kbd>B</kbd> | 打开侧聊或收起右栏 |

## 更多说明

[使用手册](docs/usage.md) · [编译说明](docs/development.md) · [更新记录](docs/CHANGELOG.md) · [反馈问题](https://github.com/SinCircle/CCG-Claude-Code-GUI/issues)

作者 **SinCircle** · [来源与许可](docs/development.md#来源与许可)

CCG 为独立开发的非官方客户端，与 Anthropic 无隶属关系。
