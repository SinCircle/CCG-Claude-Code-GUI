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
2. 首次启动时，按引导检查 CCG 更新、安装和配置 Claude Code。已有的安装和配置会自动跳过。
3. 点左上角新建会话，或从左栏继续最近的会话。可将项目文件夹拖到左栏打开。未指定项目时，默认使用 `%USERPROFILE%\.ccg\default-workspace`。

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

## 0.4.82 文件引用、会话通知与执行过程折叠

复制文件或文件夹后，粘贴到主对话或侧聊即可引用。也可以从消息和右栏直接拖入输入框。在「设置 → 通用 → 通知」中可选择使用 CCG 时是否接收其他会话的系统通知。最终回复开始时，执行过程就会收起。

## 0.4.81 继续任务、文件夹拖放与通知图标

中断后点「继续」，收到最终回复时，前后的执行过程会合并折叠。文件夹链接支持拖到资源管理器中复制。Windows 通知新增区分任务类型的单色图标，工具图标的动画周期也已统一。

## 0.4.80 手动子代理与补充指令

输入 `/subtask 任务` 可派出后台子代理，主对话能继续使用。把鼠标移到等待中的消息上，点右侧的「立即插入」可让 Claude 提前处理补充指令。点停止则撤回仍在等待的消息，保留输入框中的草稿。

## 0.4.79 侧栏、会话分支与耗时统计

历史栏和设置侧栏可拖动调宽，切换页面时保持对齐。输入 `/fork` 后可在发送前取消分支。「使用统计」新增累计耗时。更新后首次回到前台时，可查看跨过的所有版本记录。

## 0.4.78 本轮改动、继续任务与图表复制

「本轮改动」在右侧栏按文件展示差异，可逐处跳转、引用代码行并打开源文件。任务中断后可点「继续」。文件链接支持复制文件和拖到资源管理器，统计图支持复制完整 PNG 和切换横轴标签密度。

## 0.4.77 会话搜索、历史栏与 Claude 思考图标

正文搜索默认只查用户消息和最终回复。历史栏可拖动调宽，搜索时自动加宽。点击预览跳到原文，结果列表保留原来的位置。

Claude 思考图标恢复逐帧播放，每帧显示 140 毫秒，收缩时不再多停一拍。

## 0.4.76 本轮改动、全文搜索与草稿恢复

点击「本轮改动」按文件查看差异、引用代码行或撤销改动。用 `Ctrl+K` 跨会话搜索正文、文件名和报错，用 `Ctrl+F` 查找当前会话。重启后可继续编辑主对话和侧聊草稿。右击会话可重命名、添加标签或导出 Markdown。

## 0.4.75 系统提示、任务栏通知与命令换行

`/autocompact` 等本地命令的回执以灰色小字显示，上一条回复保留在正文中。后台会话完成时，任务栏标题显示 `✓ 会话名`。长命令默认自动换行。修复 Claude 思考图标收缩时的停顿，切换工具图标时保持居中。

## 0.4.74 工具动效与图表标签

工具结束后，等待下一步时图标会平滑减速。收到思考信号后立即切换到 Claude 图标。柱状图和折线图修复了日期被提前截断的问题，横轴空间不足时自动斜排或竖排。

## 0.4.73 插件列表与更新提示

「已安装」先显示本机插件列表，点名称展开说明、来源、版本和卸载操作。只有确认有新版时，开关旁才会出现升级箭头。短时间内重新打开插件页会复用查询结果。

## 0.4.72 文件标签页、插件与 Hooks

右侧预览支持同时打开多个文件，切换时保留各自的阅读位置。输入 `/plugin` 管理 Claude Code 插件、Mod 和插件市场，输入 `/hooks` 查看和编辑自动执行的操作。压缩上下文时，若 CLI 返回进度，状态行会显示本次压缩的估算输出 token 数。

## 0.4.71 工具计时与状态显示

前台工具运行满 8 秒后显示耗时，结束时收起读秒并停止图标动画。并行调用分别计时，主对话和子代理使用相同规则。文件链接跳转后用金色标出目标行。此版本也修复了手动更新后可能再次自动重启的问题。

## 0.4.70 个性化与精简回复

在「设置 → 个性化」分别选择背景色和强调色、设置对话背景图，或直接导入 [CCG 样式文件](docs/styles/README.md)。需要精简回复时，在「对话偏好 → 输出风格」选择「CCG 精简」，从新会话开始使用。

## 0.4.69 直接打开项目

首次打开项目时，选择或拖入文件夹即可连接 Claude Code。CCG 不再弹出目录信任确认。项目配置可能在连接时启动钩子和 MCP 服务，请只打开来源可信的项目。

[完整更新记录](docs/CHANGELOG.md)

## 功能说明

### 会话管理

所有项目在同一窗口中打开。左栏可按项目分组或按最近使用时间排序。两个视图共用置顶列表。右击会话可归档、恢复或移至回收站。切换会话时保留草稿、后台任务和待审批操作。仅前台正在查看的会话保持静默。其他会话完成或需要操作时，程序会显示未读标记，并按设置发送系统通知。

### 工具调用与文件预览

相邻正文之间的工具调用合并显示。执行命令时显示操作说明，写入或编辑文件时显示文件名和实时差异。展开记录可查看命令、输出和文件改动。

输入 `@` 可在正文中引用文件。回复中用 `[显示名](路径)` 链接文件或文件夹，普通文字和行内代码中的路径不会自动变成链接。单击文件链接可在右栏查看代码、Markdown 和 PDF。Office 文档及压缩包等文件由 Windows 默认应用打开。文本预览显示行号，支持语法高亮、自动换行和 `Ctrl+G` 跳转到指定行。

单击图片或视频链接直接全屏预览，单击音频链接播放。用 `![说明](路径)` 可在回复中嵌入项目内的图片、视频或音频。主会话、侧聊和子代理回复共用右上方的播放控件，同一时间只播放一个文件。

### 工作流与侧聊

例如，输入 `/subtask 检查这次改动有没有漏掉边界情况`，就能在继续主对话的同时让子代理检查代码。子代理与主对话共享项目文件。点「子代理」可查看进度或单独停止，完成后结果会显示在主对话里。

消息末尾显示当前会话的子代理、任务、监控和工作流。工作流按阶段分组，所属子代理仅在对应工作流中显示。主回复结束后，仍在运行的后台命令也会显示在这里。单击「后台命令」可查看明细，输入 `/tasks` 可查看全部后台命令。

侧聊使用 Claude Code 的原生 `side_question` 功能，支持在主任务运行时单独提问。此功能需本机 CLI 支持。

### 键盘操作

| 操作 | 功能 |
| --- | --- |
| <kbd>Enter</kbd> | 发送消息，或向当前任务补充指令 |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | 将消息加入队列 |
| <kbd>Esc</kbd> | 关闭当前菜单、拒绝待审批请求或中断任务 |
| 连按两次 <kbd>Esc</kbd> | 空闲且输入框为空时打开回退菜单 |
| <kbd>Ctrl</kbd> + <kbd>O</kbd> | 展开或收起工具记录 |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> | 搜索会话、正文、文件名与工具错误 |
| <kbd>Ctrl</kbd> + <kbd>F</kbd> | 查找当前会话，包括尚未显示的历史 |
| <kbd>Ctrl</kbd> + <kbd>N</kbd> | 新建会话 |
| <kbd>Ctrl</kbd> + <kbd>H</kbd> | 显示或隐藏历史侧栏 |
| <kbd>Ctrl</kbd> + <kbd>,</kbd> | 打开设置 |
| <kbd>Ctrl</kbd> + <kbd>B</kbd> | 打开侧聊或收起右栏 |

## 更多说明

[使用手册](docs/usage.md) · [编译说明](docs/development.md) · [更新记录](docs/CHANGELOG.md) · [反馈问题](https://github.com/SinCircle/CCG-Claude-Code-GUI/issues)

作者 **SinCircle** · [来源与许可](docs/development.md#来源与许可)

CCG 为独立开发的非官方客户端，与 Anthropic 无隶属关系。
