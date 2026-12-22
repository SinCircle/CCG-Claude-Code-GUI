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
  <a href="https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/latest/download/ccg.exe"><strong>下载 Windows x64 版</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#功能说明">功能说明</a> ·
  <a href="docs/CHANGELOG.md">更新记录</a> ·
  <a href="docs/development.md">编译说明</a>
</p>

## 快速开始

CCG 是免安装的 Windows x64 客户端，运行需要 Microsoft Edge WebView2 Runtime。程序直接调用本机的 Claude Code，沿用现有账户、模型配置和会话历史。

1. 下载 [ccg.exe](https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/latest/download/ccg.exe)，双击运行。SHA-256 校验值见[发布说明](https://github.com/SinCircle/CCG-Claude-Code-GUI/releases/latest)。
2. CCG 自动连接本机 Claude Code。未检测到时，按 <kbd>Ctrl</kbd> + <kbd>,</kbd> 打开设置，在「Claude Code」一行选择「一键安装」。
3. 从历史记录恢复会话，或选择项目目录并新建会话。

> 关闭窗口后，后台任务继续运行。要退出程序，请右击系统托盘中的 CCG 图标，选择「完全退出」。

<details>
<summary><strong>从终端启动</strong></summary>

在 `ccg.exe` 所在目录打开 PowerShell，或将下表中的 `.\ccg.exe` 替换为程序的完整路径。

| 命令 | 说明 |
| --- | --- |
| `.\ccg.exe` | 首次启动时打开当前目录，已运行时唤回窗口 |
| `.\ccg.exe -c` | 继续当前目录最近一次会话 |
| `.\ccg.exe -r` | 查看当前目录的会话历史 |
| `.\ccg.exe --global` | 查看所有项目的会话历史 |

</details>

## 0.4.43 更新进度与文件图标

- 下载 CCG 更新时显示百分比，悬停可查看已下载大小和总大小。安装或更新 Claude Code 时显示当前阶段，CLI 提供百分比时同步显示。关闭设置再打开可继续查看进度。
- 输入框、回复、工具详情和预览标签共用文件图标。PDF、Word、Markdown 和 TeX 使用独立图标，表格、演示文稿、音视频和压缩包等按类型区分。
- 「设置 → CLAUDE.md → 配置指令」直接显示提示词开头，可滚动查看全文。「仅复制」和「帮我处理」仍使用完整提示词。在未保存修改的提示框中选择「继续编辑」后，焦点回到编辑器。
- 移除 `Ctrl+Q` 完全退出和 `Ctrl+W` 隐藏窗口的快捷键。关闭窗口后任务继续在后台运行。要退出程序，请右击系统托盘中的 CCG 图标，选择「完全退出」。

[完整更新记录](docs/CHANGELOG.md)

## 功能说明

### 会话管理

所有项目在同一窗口中打开。左栏可按项目分组或按最近使用时间排序。两个视图共用置顶列表。右击会话可归档、恢复或移至回收站。切换会话时保留草稿、后台任务和待审批操作。仅前台正在查看的会话保持静默。其他会话完成或需要操作时，程序会显示未读标记，并按设置发送系统通知。

### 工具调用与文件预览

相邻正文之间的工具调用合并显示。执行命令时显示操作说明，写入或编辑文件时显示文件名和实时差异。展开记录可查看命令、输出和文件改动。

输入 `@` 可在正文中引用文件。单击会话中的文件名可在右栏查看代码、Markdown、PDF 和常见图片。Office 文档、音视频及压缩包等文件由 Windows 默认应用打开。代码默认显示行号和语法高亮，保留原有换行。

### 工作流与侧聊

消息末尾显示当前会话的子代理、任务、后台命令、监控和工作流。工作流按阶段分组，所属子代理仅在对应工作流中显示。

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
| <kbd>Ctrl</kbd> + <kbd>,</kbd> | 打开设置 |
| <kbd>Ctrl</kbd> + <kbd>B</kbd> | 打开侧聊或收起右栏 |

## 更多说明

[使用手册](docs/usage.md) · [编译说明](docs/development.md) · [更新记录](docs/CHANGELOG.md) · [反馈问题](https://github.com/SinCircle/CCG-Claude-Code-GUI/issues)

作者 **SinCircle** · [来源与许可](docs/development.md#来源与许可)

CCG 为独立开发的非官方客户端，与 Anthropic 无隶属关系。
