# 编译说明

[返回首页](../README.md)

## 构建环境

- Windows x64
- Node.js 24 和 npm
- Rust stable，目标平台为 `x86_64-pc-windows-msvc`
- Visual Studio C++ 构建工具及 Windows SDK
- Microsoft Edge WebView2 Runtime

## 编译与发布

在项目根目录打开 PowerShell，依次执行以下命令。

```powershell
npm ci
npm run desktop
```

构建完成后，PowerShell 输出 `release/ccg.exe` 的 SHA-256 校验值。发布时仅上传 `ccg.exe`，将校验值写入对应版本的发布说明。应用更新使用 GitHub 最新稳定版，标签采用 `v主版本.次版本.修订号`，须与程序文件版本一致。更新器会核对 GitHub 返回的文件名、大小和 SHA-256。

界面资源、资源管理器菜单脚本和第三方许可声明均嵌入 `ccg.exe`。下载后可直接运行。未检测到本机 Claude Code 时，可从设置中安装。

「设置 → 关于 → 更新日志」从 [中文记录](CHANGELOG.md) 和 [英文摘要](CHANGELOG.en.md) 读取版本内容。发版时在两份文档开头按 `## 版本号 标题` 添加条目，构建后可用 `node scripts/explorer-switch-smoke.mjs` 检查中英文版本列表、切换和折叠。

开发时可运行 `.\scripts\msvc.cmd npm.cmd run tauri dev`。测试实际会话前，需先在本机配置 Claude Code。

## 本地检查

- `npm run check` 和 `npm test` 检查界面类型、事件合并、授权和附件。
- `npm test -- src/lib/activity.test.ts src/lib/fold/fileLinks.test.ts` 单独检查活动归类、短任务过滤及中英文文件名识别。
- `.\scripts\msvc.cmd cargo test --release --manifest-path src-tauri/Cargo.toml` 测试历史与通信适配。
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-explorer-menu.ps1` 在内存中模拟资源管理器菜单注册和恢复。
- `powershell.exe -NoProfile -File scripts/test-cli-install.ps1` 离线验证安装流程、发布者签名和校验失败处理。
- `node scripts/reference-smoke.mjs` 在无头 Edge 中检查文件图标、选文引用、会话拖放与消息回放。
- `node scripts/persona-smoke.mjs` 在独立的无头 Edge 配置中检查 形象、鲸尾动画、随机图片、减少动画、重载及主题导入导出。
- `node scripts/library-smoke.mjs` 覆盖本地检索、早期消息定位、项目日期筛选、重命名与标签、置顶和归档。`node scripts/draft-smoke.mjs` 验证主聊、侧聊及图片草稿，`node scripts/history-restart.mjs` 复用临时配置跨进程测试。
- `node scripts/turn-review-smoke.mjs` 在隔离项目中通过回环模型执行两次编辑和一次新建，检查差异合并、行号引用、外部冲突和按文件撤销。上述桌面脚本均可将测试程序路径作为第一个参数。
- `node scripts/source-preview-smoke.mjs` 检查带行号的文件引用、文本高亮、自动换行和长文件预览。
- `node scripts/project-removal-smoke.mjs` 用模拟会话检查单条和整组删除、草稿保护、回收失败、分页补位、项目换位及删除后快速切换，不会操作系统回收站。
- `node scripts/copy-smoke.mjs` 在无头 Edge 中使用内存剪贴板检查图片、PDF 画布、选文、命令、长输出和报错信息的右键复制。
- `node scripts/media-smoke.mjs` 使用本机 ffmpeg 生成无声测试片段，在无头 Edge 中验证媒体预览、全局播放切换、窄窗口、会话切换与释放。应用运行时不依赖 ffmpeg。
- `node scripts/preview-smoke.mjs` 使用无头 Edge 检查图表、思维导图和关系图的布局、主题、键盘读数、源码切换、全屏预览、流式更新与异常回退。
- `node scripts/pdf-scroll-smoke.mjs` 在无头 Edge 中检查 PDF 连续滚动、横竖页混排、缩放定位、页码同步和画布释放。
- `node scripts/table-layout-smoke.mjs` 检查不同窗口宽度下的表格、消息与输入框对齐，以及输入框增高后的滚动位置。
- `node scripts/segments-smoke.mjs` 逐帧检查分段控件的滑动、最终对齐与减少动画设置。
- `node scripts/send-smoke.mjs` 在无头 Edge 中检查主聊和侧聊的消息气泡是否直接显示，覆盖编辑重发、带图发送、首次滚动、慢回执、失败恢复、补充指令分批生效和输入栏宽度适配。
- `node scripts/failure-smoke.mjs` 在无头 Edge 中模拟 API 报错，检查主聊和侧聊的提示、详情复制、草稿保留与手动重试。
- `node scripts/side-chat-motion-smoke.mjs` 验证侧聊新回答的分段呈现及历史回答的直接显示。
- `node scripts/project-model-smoke.mjs` 验证模型与推理强度的独立选择、Max 回退处理，以及跨项目切换、历史会话和空闲重连时的生效值。
- `node scripts/install-smoke.mjs` 通过模拟接口验证中英文安装入口、失败重试与安装后重连。
- `node scripts/instructions-smoke.mjs` 在无头 Edge 中模拟剪贴板、文件和会话，检查系统提示词管理、标题菜单多选、空闲时重连、会话隔离、CCG 适配指令、直接连接、失败重试及草稿保留。
- `node scripts/app-update-smoke.mjs` 在无头 Edge 中模拟窗口焦点、更新接口和时钟，检查任务栏标题、下载进度、空闲计时与重启选择。模拟更新重启时还会检查前后台会话各续跑一次、跳过已完成的回复、保留草稿，以及待审批和工具执行期间延后重启。
- `.\scripts\msvc.cmd cargo test --manifest-path src-tauri/Cargo.toml app_update::tests::verify_github_release -- --ignored` 下载公开的稳定版到内存，验证发布信息和文件摘要，不安装或运行。

## 桌面与集成测试

需要本机 Claude Code、Edge 和 WebView2。桌面测试会打开独立的测试窗口。涉及模型请求的集成测试使用临时目录和本地模拟响应。建议逐项运行。

- `.\scripts\msvc.cmd cargo test --release --manifest-path src-tauri/Cargo.toml bridge:: -- --include-ignored` 使用本机 CLI 和临时目录的模拟模型接口。
- `node scripts/landing-smoke.mjs release/ccg.exe` 用模拟 CLI 验证全局历史页自动初始化、读取设置和隔离参数，检查进入项目时释放连接，全程不发送消息。
- `node scripts/cli-compat-smoke.mjs release/ccg.exe` 模拟两种 CLI 参数支持情况，验证历史页隔离、项目重连及首次消息仅发送一次。
- `node scripts/steer-smoke.mjs release/ccg.exe` 用本地模拟响应验证停止与立即插入、未发送的补充指令和草稿保留，以及手动子代理的上下文、审批、停止与结果回传。
- `node scripts/continue-smoke.mjs release/ccg.exe` 在当前会话和重开的历史会话中验证停止、继续、执行过程合并折叠和中断位置回看。
- `node scripts/startup-smoke.mjs release/ccg.exe` 用本机 CLI 和本地模拟接口验证首次打开目录直接连接、切换项目不自动发送消息及首次发送复用连接。
- `node scripts/ui-smoke.mjs release/ccg.exe` 用 WebView2 和本地模拟接口验证窗口交互，包括单项和多项后台活动默认折叠、详情跳转、展开后的首行和缩进对齐。
- `node scripts/update-smoke.mjs release/ccg.exe` 用隔离的模拟 CLI 验证更新检查、缓存、下载进度、版本复查与失败重试。
- `node scripts/permission-restart.mjs release/ccg.exe` 用同一隔离配置重复启动，逐帧检查工具栏，核对普通模式和绕过权限模式在不同项目中的实际 CLI 启动参数。
- `node scripts/zoom-smoke.mjs release/ccg.exe` 验证窗口缩放限制、触摸平移与图片、PDF 独立缩放。
- `node scripts/polish-smoke.mjs release/ccg.exe` 验证中英文初始化、权限菜单居中和侧栏展开。
- `node scripts/explorer-switch-smoke.mjs` 在 `npm run build` 后运行。在独立浏览器中检查资源管理器菜单、系统通知开关和状态反馈。
- `node scripts/compact-history-smoke.mjs release/ccg.exe` 在隔离目录中验证压缩后打开会话能恢复上文和工具详情，并排除已回退的消息。
- `node scripts/tool-motion-smoke.mjs release/ccg.exe` 在 WebView2 里逐帧检查工具提示的上滚、渐变、计数位置和完成后的折叠。
- `node scripts/tool-layout-smoke.mjs release/ccg.exe` 检查长路径、命令展开和窄窗换行。
- `node scripts/pin-smoke.mjs release/ccg.exe` 检查置顶、取消、搜索与跨视图显示，核对会话时间保持不变。
- `node scripts/activity-smoke.mjs` 在 Edge 中逐帧检查后台活动增减、分类切换、动画中断与窄窗口布局。
- `node scripts/settings-smoke.mjs` 使用隔离的内存配置，验证设置导航、MCP、技能可见性范围、自动记忆全局开关、文件编辑冲突、草稿恢复与窄窗口布局。
- `node scripts/history-archive-smoke.mjs` 使用模拟会话和 Tauri 接口，验证归档、搜索、恢复、取消删除与回收失败后的状态。
- `node scripts/sidebar-stability-smoke.mjs release/ccg.exe` 检查逐字输入、清空、切换、恢复和发送时的侧栏变化。
- `node scripts/sidebar-edge-smoke.mjs release/ccg.exe` 检查侧栏末行在不同窗口宽度与高度下完整可见。
- `node scripts/icon-smoke.mjs` 检查工具图标的连续循环、静止态及减少动态效果，生成离线动效预览和七组分帧对照。
- `node scripts/notification-icons.mjs` 使用 `src/lib/claude-logo.svg` 和 Lucide 生成通知左侧的浅色、深色两套单色图标。修改图形后重新生成并一并提交 `src-tauri/icons/notices` 下的 PNG。
- `node scripts/stream-smoke.mjs release/ccg.exe` 检查实时汇报、正文动画、减少动画设置和文件名预览。
- `node scripts/preview-switch-smoke.mjs` 在无界面 Edge 中回放连续写入，逐帧检查文件名与内容同步、高度过渡及减少动态效果。
- `node scripts/background-smoke.mjs release/ccg.exe` 验证隐藏、最小化、恢复、审批、前后台标题、按会话通知、任务栏角标、项目切换和草稿，测试时禁用实际系统弹窗。
- `node scripts/document-smoke.mjs release/ccg.exe` 用临时文件验证行内引用、文件和文件夹拖出、命令提示、默认应用打开请求、文档预览和图片缩放。
- `node scripts/image-mentions-smoke.mjs release/ccg.exe` 检查多图插入、移除与编号、发送顺序和编辑恢复。
- `node scripts/title-smoke.mjs release/ccg.exe` 检查输入与自动标题的切换、会话恢复和工具等待时不同宽度的单行布局。
- `node scripts/history-restart.mjs release/ccg.exe` 使用临时配置和测试会话，验证重启后保留置顶列表、左栏视图及折叠状态。
- `node scripts/benchmark.mjs release/ccg.exe` 用独立 WebView2 配置和本机历史记录测量窗口启动，不发送消息。

## 代码位置

| 模块 | 路径 |
| --- | --- |
| CLI 通信 | `src-tauri/src/bridge.rs` |
| 会话历史 | `src-tauri/src/history.rs` |
| 对话状态 | `src/lib/session.svelte.ts` |
| 工具调用折叠 | `src/lib/fold/` |

## 来源与许可

CCG 由 SinCircle 独立开发，程序不包含 Claude Code。界面标识取自 [Claude 官方资源](https://platform.claude.com/docs/en/manage-claude/oauth-apps/buttons#logo-file)。思考图标沿用 [Claude Code Action](https://github.com/anthropics/claude-code-action/blob/main/src/github/operations/comments/common.ts#L3-L4) 的原始画面，合并重复停留后按每帧 140 毫秒循环播放。

本地便携版的通知音取自 Codex 桌面应用的 `codex-notification.wav`。

构建时，`scripts/notices.mjs` 将本地依赖的版本和许可信息汇总到 `dist/THIRD-PARTY-NOTICES.txt`。该文件随界面资源一同嵌入程序，可在「设置 → 关于 → 第三方许可」中离线查看。
