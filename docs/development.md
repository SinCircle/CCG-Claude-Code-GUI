# 编译说明

[返回首页](../README.md)

## 构建环境

- Windows x64
- Node.js 24 和 npm
- Rust stable，目标平台为 `x86_64-pc-windows-msvc`
- Visual Studio C++ 构建工具及 Windows SDK
- Microsoft Edge WebView2 Runtime

## 编译与打包

在项目根目录打开 PowerShell，依次执行以下命令。

```powershell
npm ci
npm run desktop
```

| 输出 | 内容 |
| --- | --- |
| `release/ccg.exe` | 独立可执行文件 |
| `artifacts/CCG-<版本号>-Windows-x64.zip` | Windows 发行包 |
| `artifacts/SHA256SUMS.txt` | 发行包校验值 |

开发时可运行 `.\scripts\msvc.cmd npm.cmd run tauri dev`。测试实际会话前，需先在本机配置 Claude Code。

## 本地检查

- `npm run check` 和 `npm test` 检查界面类型、事件合并、授权和附件。
- `.\scripts\msvc.cmd cargo test --release --manifest-path src-tauri/Cargo.toml` 测试历史与通信适配。
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-explorer-menu.ps1` 在内存中模拟资源管理器菜单注册和恢复。

## 桌面与集成测试

需要本机 Claude Code、Edge 和 WebView2。桌面测试会打开独立的测试窗口。涉及本机 CLI 的集成测试使用临时目录和本地模拟响应。建议逐项运行。

- `.\scripts\msvc.cmd cargo test --release --manifest-path src-tauri/Cargo.toml bridge:: -- --include-ignored` 使用本机 CLI 和临时目录的模拟模型接口。
- `node scripts/ui-smoke.mjs release/ccg.exe` 用 WebView2 和本地模拟接口验证完整窗口交互。测试使用独立的临时目录。
- `node scripts/update-smoke.mjs release/ccg.exe` 用隔离的模拟 CLI 验证更新、版本复查与失败重试。
- `node scripts/polish-smoke.mjs release/ccg.exe` 验证中英文初始化、权限菜单居中和侧栏展开。
- `node scripts/explorer-switch-smoke.mjs` 在独立浏览器中模拟资源管理器菜单读写，检查浅色和深色开关的键盘操作、悬停及对齐。
- `node scripts/compact-history-smoke.mjs release/ccg.exe` 在隔离目录中验证压缩后打开会话能恢复上文和工具详情，并排除已回退的消息。
- `node scripts/tool-motion-smoke.mjs release/ccg.exe` 在 WebView2 里逐帧检查工具提示的上滚、渐变、计数位置和完成后的折叠。
- `node scripts/tool-layout-smoke.mjs release/ccg.exe` 检查长路径、命令展开和窄窗换行。
- `node scripts/sidebar-stability-smoke.mjs release/ccg.exe` 检查逐字输入、清空、切换、恢复和发送时的侧栏变化。
- `node scripts/sidebar-edge-smoke.mjs release/ccg.exe` 检查侧栏末行在不同窗口宽度与高度下完整可见。
- `node scripts/icon-smoke.mjs` 检查工具图标的连续循环、静止态及减少动态效果，生成离线动效预览和七组分帧对照。
- `node scripts/stream-smoke.mjs release/ccg.exe` 检查实时汇报、正文动画、减少动画设置和文件名预览。
- `node scripts/background-smoke.mjs release/ccg.exe` 验证隐藏、最小化、恢复、审批、跨会话通知、任务栏角标、项目切换和草稿，测试时禁用实际系统弹窗。
- `node scripts/document-smoke.mjs release/ccg.exe` 用临时文件验证行内引用、命令提示、文档预览和图片缩放。
- `node scripts/image-mentions-smoke.mjs release/ccg.exe` 检查多图插入、移除与编号、发送顺序和编辑恢复。
- `node scripts/title-smoke.mjs release/ccg.exe` 检查输入与自动标题的切换、会话恢复和工具等待时不同宽度的单行布局。
- `node scripts/history-restart.mjs release/ccg.exe` 使用临时配置和测试会话，验证重启后保留左栏视图及折叠状态。
- `node scripts/benchmark.mjs release/ccg.exe` 用独立 WebView2 配置测量窗口启动，只读取本机历史信息。

## 代码位置

| 模块 | 路径 |
| --- | --- |
| CLI 通信 | `src-tauri/src/bridge.rs` |
| 会话历史 | `src-tauri/src/history.rs` |
| 对话状态 | `src/lib/session.svelte.ts` |
| 工具调用折叠 | `src/lib/fold/` |

## 来源与许可

CCG 由 SinCircle 独立开发。发行包不包含 Claude Code。界面标识取自 [Claude 官方资源](https://platform.claude.com/docs/en/manage-claude/oauth-apps/buttons#logo-file)，运行指示动画取自 [Claude Code Action](https://github.com/anthropics/claude-code-action/blob/main/src/github/operations/comments/common.ts#L3-L4)。

第三方依赖的版本及许可信息见发行包内的 `THIRD-PARTY-NOTICES.txt`。构建时由 `scripts/notices.mjs` 从本地依赖中汇总。
