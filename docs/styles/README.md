# CCG 样式文件 v1

在「设置 → 个性化」中导入一份 `.ccg.css`，即可应用整套样式。想调整现有样式时，点「编辑 CSS」。按 `Ctrl+S` 应用，点「导出」保存为可分享的文件。随附的[青雾](mist.ccg.css)、[亚麻](linen.ccg.css)、[鸢尾](iris.ccg.css)也是 CCG 自带的配色源文件。

## 最小示例

将下列内容保存为 UTF-8 文件 `harbor.ccg.css`。第一行声明格式版本、名称和可选作者。名称与作者各为 1 到 60 个字符，不使用 `|`、`*` 或换行。

```css
/* @ccg-style 1 | Harbor | CCG */

:root:not(.dark) {
  --accent: #187565;
  --accent-text: #116052;
}

:root.dark {
  --accent: #87d8c9;
  --accent-text: #97e4d7;
}

.timeline .prompt {
  border-radius: 16px;
}
```

## 配色和组件

「背景色」预设控制页面、面板、分隔线及配套文字颜色。「强调色」预设只替换 `--accent` 和 `--accent-text`。两组选项独立生效，自定义颜色只修改当前明暗模式。导入文件会应用整套规则，导出会保留当前组合。

使用 `:root` 设置共用值，`:root:not(.dark)` 针对浅色，`:root.dark` 针对深色。未指定的值沿用 CCG。颜色变量使用六位 `#RRGGBB`。浅色和深色下，正文与页面、面板、悬停底色的对比度均需达到 4.5∶1。

| 变量 | 用途 |
| --- | --- |
| `--bg`、`--panel`、`--hover`、`--line` | 页面、面板、悬停与消息底色、分隔线 |
| `--ink`、`--muted`、`--subtle`、`--activity` | 正文、辅助文字、次要标注、活动摘要 |
| `--accent`、`--accent-text` | 强调色和强调文字 |
| `--green`、`--red` | 成功与错误状态 |

| 选择器 | 作用范围 |
| --- | --- |
| `.timeline .prompt`、`.side-chat .question` | 主对话、侧聊中的用户消息 |
| `.composer .box` | 输入框 |
| `.prose`、`.prose blockquote`、`.prose code` | 回复正文、引用、代码 |
| `.snippet`、`.preview`、`.timeline .summary` | 代码块、图表卡片、活动摘要 |

每条规则写一个选择器。可在组件选择器前加上述任一根选择器和空格，例如 `:root.dark .preview`。支持 `color`、`background-color`、`border-color`、`border-radius`、`box-shadow`、`font-family`、`font-weight`、`letter-spacing`、`word-spacing`、`line-height`、`text-decoration-color`。值由 WebView2 解析，可引用 `var(--accent)` 等变量。

CSS 正文最多 64 KiB、64 条平铺规则。使用简单声明，避免分号或花括号出现在字符串中。不接受嵌套、外部资源、`@` 规则、`!important`、转义字符、`attr()`、`env()` 或自定义 URL。非法文件不会替换当前样式。

## 便携背景

由 CCG 自动处理。制作样式时选择本地图片并调整不透明度，导出即可。编辑器只显示上面的 CSS 部分。发布前请确认你有权分享选用的原图，原文件的元数据也会随图保留。

其他工具可以在文件末尾追加以下独立规则。按示例顺序填写字段，将 `BASE64` 替换为无换行的标准 Base64 字符串。此段是唯一允许的资源引用。

```css
:root {
  --ccg-opacity: 12%;
  --ccg-image: url("data:image/png;base64,BASE64");
}
```

- 图片可用 `image/png`、`image/jpeg` 或 `image/webp`，原图不超过 8 MiB 和 2500 万像素。不透明度取 3 到 40 的整数百分比。
- 整个文件最多 12 MiB。导入时会检查图片标识和实际解码结果。省略该规则会应用纯色背景。
- 此文件只负责界面外观。回复方式在「对话偏好 → 输出风格」中独立设置。
