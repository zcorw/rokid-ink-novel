# rokid-ink-novel — 项目级开发规范

本文件仅记录 `rokid-ink-novel` 项目专属配置与技术约束（通用协作与管理规范见全局 `AGENTS.md`）。

## 1. 技术栈与核心依赖

- **运行环境**：Node.js `>= 22.12.0`（ESM `"type": "module"`，内置 `node:test` 与 `node:sqlite`）。
- **Rokid 眼镜端**：`@yodaos-pkg/ink` (`0.21.1`)、`@yodaos-pkg/aix-cli` (`0.13.0`)、`rokid-ink-pager` (`github:zcorw/rokid-ink-pager`)、`rokid-head-pointer` (`^0.3.1`)、`@zcorw/dochub-sdk` (`^0.2.0`)。
- **云端后端**：Cloudflare Worker (`wrangler 4.171.1`) + Cloudflare D1（元数据与字节偏移索引）+ Cloudflare R2（按每 100 章分片的未压缩 JSONL 正文）。

## 2. 目录结构

- `agent/`：Rokid AIUI Ink Agent 源码（`app.json`、`pages/index/index.ink`、`components/reader-card/index.ink`、`lib/`）。
- `src/`：Cloudflare Worker 源码（`index.js`、`novel.js`、`dochub-proxy.js`）。
- `migrations/`：D1 SQL 迁移脚本（`novel-v1.sql`）。
- `scripts/`：书籍数据打包/上传脚本、Agent 构建校验脚本与本地预览服务器。
- `preview/`：
  - `import-preview.html`：零依赖静态 HTML 待导入书籍预览器（可直接双击或拖入本地文件检查）。
  - `agent.html`：本地原生 Ink 运行时预览页。
- `tests/`：Node 原生单元测试与集成测试。
- `DATA_AGENT.md`：面向用户的 AI 书籍预处理协议文档（章·节结构整理规范）。

## 3. 常用命令

```powershell
# 安装依赖
npm install

# 同步外部库至 agent/lib/（ink-pager / head-pointer / dochub-sdk）
npm run prebuild

# 运行全量单元测试
npm test

# 整理/校验本地待导入书籍（生成 R2 分片、upload-manifest.json 与 import.sql）
npm run book:prepare -- data/books/<book_id>

# 上传分片至 Cloudflare R2（默认并发 4，逐文件 SHA-256 校验）
npm run book:upload -- --manifest data/books/<book_id>/upload-manifest.json --bucket <R2_BUCKET>

# 校验并打包 Rokid Agent (.aix)
npm run agent:build

# 启动本地 Cloudflare Worker（127.0.0.1:8787）
npm run dev

# 启动本地原生 Ink 预览（127.0.0.1:4174）
npm run agent:preview
```

## 4. 部署方式

1. 复制 `wrangler.production.example.jsonc` 为 `wrangler.local.production.jsonc`，填入真实的 Cloudflare `account_id`、D1 `database_id`、R2 `bucket_name` 与 DocHub 环境变量。
2. 设置 Worker 静态 API 密钥：`npx wrangler secret put NOVEL_API_KEY --config wrangler.local.production.jsonc`。
3. 首次建表：`npm run db:schema:remote`。
4. 按 `DATA_AGENT.md` 准备书籍并在 `preview/import-preview.html` 核验后，先 `book:upload` 上传 R2，再执行 `npx wrangler d1 execute ... --file data/books/<book_id>/import.sql`。
5. 执行 `npm run cloud:check` 与 `npm run cloud:deploy` 发布 Worker。
6. 复制 `agent.config.example.json` 为 `agent.config.local.json`，填入已部署的 Worker HTTPS 地址与同一 `apiKey`，执行 `npm run agent:build` 生成带时间戳的 `dist/rokid-ink-novel-agent-<YYYYMMDD-HHmmss>.aix`，导入 Rokid AIUI Studio 并同步至眼镜。

## 5. Rokid 真机约束与业务底线

- **`ink:for` 约束**：所有 `ink:for` 列表渲染必须直接写在 `<page>`（`agent/pages/index/index.ink`）中，不得放在自定义子组件内。
- **头部指针静态布局同步**：修改 `index.ink` 中的 `.grid-*` / `.hdr-*` 样式后，必须运行 `npm run prebuild` 让 `rokid-head-pointer sync` 重新生成 `agent/lib/head-pointer.js` 中的 `hpLayouts`。
- **禁止假设全局 `URL` 构造器**：`agent/lib/` 内的网络模块必须使用正则与手动查询拼接，不得依赖全局 `URL`；同时对 `localStorage`、`AbortController`、`Intl.Segmenter` 做防御性回退。
- **视口刷新策略**：不得依赖 `onResize`、不得轮询尺寸、不得隐藏系统状态栏；仅在 `onLoad` / `onReady` / `onShow` / `onTargetChanged` / `onStatusBarChange` 与按键前刷新。
- **长按语音唤醒约束**：仅在正文阅读态（`screen === 'reading' && mode === 'reading'`）拦截 `onVoiceWakeup`（`assistant`）以一键进入多句翻译，其他页面必须交还系统语音助手；仍仅声明 `["INTERNET"]` 权限（语音搜书留待二期）。
- **隐私与版权隔离**：原始书籍文件、`data/`、`agent.config.local.json`、`wrangler.local.*`、`agent/generated/`、`dist/` 均严格排除在 Git 之外，严禁提交到仓库。
