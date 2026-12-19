# 开发和验证

建议使用 Node.js 24、Rust stable MSVC、Visual Studio C++ 构建工具和 Windows SDK。在源码目录运行 `npm ci` 和 `npm run desktop`，程序放在 `release`，Windows x64 压缩包放在 `artifacts`。使用 `.\scripts\msvc.cmd npm.cmd run tauri dev` 开发。

## 本地检查

- `npm run check` 和 `npm test` 检查界面类型、事件合并、授权和附件。
- `.\scripts\msvc.cmd cargo test --release --manifest-path src-tauri/Cargo.toml` 测试历史与通信适配。
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-explorer-menu.ps1` 在内存里模拟资源管理器菜单注册和恢复。

## 桌面与集成测试

需要本机 Claude Code、Edge 和 WebView2。桌面测试会打开独立的测试窗口。涉及本机 CLI 的集成测试使用临时目录和本地模拟响应。建议逐项运行。

- `.\scripts\msvc.cmd cargo test --release --manifest-path src-tauri/Cargo.toml bridge:: -- --include-ignored` 使用本机 CLI 和临时目录的模拟模型接口。
- `node scripts/ui-smoke.mjs release/ccg.exe` 用 WebView2 和本地模拟接口验证完整窗口交互。测试输入和文件仅用于隔离夹具。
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

通信适配在 `src-tauri/src/bridge.rs`，历史适配在 `src-tauri/src/history.rs`，对话状态在 `src/lib/session.svelte.ts`，Fold 在 `src/lib/fold/`。协议变化优先在适配器中处理，新增工具名由通用渲染器接收。
