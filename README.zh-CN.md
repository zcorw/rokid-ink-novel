# Rokid 墨读小说（`rokid-ink-novel`）

[English](README.md) | 简体中文

面向 **Rokid 智能眼镜**的独立小说阅读器 Agent，基于 `rokid-ink-pager`、`rokid-head-pointer`、`@zcorw/dochub-sdk` 与 **Cloudflare Worker（D1 + R2）** 构建，支持静态 `X-Api-Key` 访问控制与类圣经「章·节」格式精细阅读及 Notion 摘录。

## 核心特性

- **启动直达断点续读**：启动 Agent 时若本地存在进度，直接续读上次阅读的小说、章节及精确页码/UTF-16 位置；首次无记录时直接进入小说书架。
- **头部指针 2 列书架与 100 章分桶目录**：
  - 书架采用 2 列卡片网格显示书名与阅读进度，点选已有进度的书直接续读；
  - `≤100 章`直接进入 7 列章号网格，`>100 章`按 **100 章/桶**（4 列分段桶）二级导航，支持正/倒序切换、底栏实时预览真实章名、28px 上下边缘带自动滚动与 800ms 凝视选定；
  - 正文阅读页**双击镜腿（Backspace）直接返回当前章所在分桶目录**，阅读历史**仅按书籍去重**。
- **无损分页、自定义视窗与下一章预取**：复用 `rokid-ink-pager` 与两步式视窗设置（高度 → 垂直位置），调整视窗后按 UTF-16 偏移无损重排；阅读时静默预取下一章实现无缝跨章翻页。
- **多句 Gemini Flash 翻译**：正文阅读态**长按镜腿**（或在阅读菜单中间位点击「翻译句子」）进入多句选句模式（交互与书摘一致，支持连续与不连续勾选多句），通过 Cloudflare Worker 代理调用 Gemini Flash 并经 D1 缓存，译文仅在眼镜端分页展示，不写入 Notion。
- **Notion 按节书摘（DocHub）**：依托章·节结构支持阅读页按节多选（含不连续选节）+ 悬浮确认框，经 Worker `/dochub/v1/*` 反代同步至 Notion。
- **AI 预处理协议 + 零服务静态 HTML 预览器**：通过 [DATA_AGENT.md](DATA_AGENT.md) 让任意 AI 将 TXT/EPUB/Markdown 等小说整理为标准章·节数据，并在上传前用本地静态页 `preview/import-preview.html` 直观审核章·节结构与 480×352 眼镜排版效果。
- **静态 `X-Api-Key` 私有鉴权**：在 Worker 与本地 `agent.config.local.json` 配置同一密钥，眼镜端零登录即可保护个人书库不被公开扫描。

## 快速开始

```powershell
# 1. 安装依赖并同步客户端库
npm install
npm run prebuild

# 2. 运行测试
npm test
```

### 书籍预处理与预览

1. 将源文件与 [DATA_AGENT.md](DATA_AGENT.md) 交给 AI，在 `data/books/<book_id>/source/` 生成 `book.json` 与 `chapters.jsonl`。
2. 运行打包与校验：
   ```powershell
   npm run book:prepare -- data/books/<book_id>
   ```
3. 直接用浏览器打开 `preview/import-preview.html`，拖入 `data/books/<book_id>` 预览章节目录、章·节标号与眼镜分页效果。
4. 确认无误后上传 R2 并导入 D1：
   ```powershell
   npm run book:upload -- --manifest data/books/<book_id>/upload-manifest.json --bucket <YOUR_R2_BUCKET>
   npx wrangler d1 execute <YOUR_D1_NAME> --remote --config wrangler.local.production.jsonc --file data/books/<book_id>/import.sql
   ```

### 构建并安装 Rokid Agent（`.aix`）

复制 `agent.config.example.json` 为 `agent.config.local.json`，填入 Worker HTTPS 地址与 `apiKey`，然后执行：

```powershell
npm run agent:build
```

将生成的带时间戳安装包 `dist/rokid-ink-novel-agent-<YYYYMMDD-HHmmss>.aix` 导入 Rokid AIUI Studio 并同步至眼镜。
