# Ember 全站升级设计

日期：2026-11-28

## 目标与边界

这次升级把 Ember 从“文章后台 + 静态项目目录”升级为“文章、项目和网摘统一管理的个人内容平台”，同时保持 Cloudflare Pages、D1、KV 和现有三种角色模型。

已确认的决策：

- 项目展示内容以 D1 为生产环境唯一来源。
- `src/content/projects/*.md` 保留为迁移输入、本地开发回退和灾备素材。
- GitHub 只读同步公开仓库元数据，不申请修改仓库描述、Topics 或代码的 OAuth 权限。
- 项目管理仅活跃 `owner` 可用。
- `editor` 继续管理文章和网摘，不可管理项目策划内容。
- `reader` 不进入后台。
- 公开页面修改后立即生效，无需重新部署。

不在本阶段加入公共用户社交关系、点赞、复杂订阅系统或 GitHub 仓库写操作。

## 现状与根因

当前项目页由 Astro Content Collection 和构建期 GitHub API 组合生成。精选项目来自 Markdown 文件，普通仓库来自 `src/lib/github.ts` 的构建期抓取，项目页和首页对仓库缓存的读取方式也不同。后台没有项目路由、项目 API、项目表或项目权限函数，因此所有者无法管理项目页是功能缺失，而非角色判断错误。

网摘已经使用 D1 动态读取，但数据模型只有标题、URL、简介和三个固定分类，无法支持图标、精选、排序、标签、类型和失效状态。

文章和用户内容已经由 D1 动态提供，现有 CSRF、Origin、版本号和角色权限机制可以复用。

## 目标架构

### 数据源

- D1：文章、项目、网摘、站点设置、用户、同步状态。
- KV：文章图片、头像、GitHub 仓库和贡献数据的快照。
- Pages/Worker：公开页面、后台页面和 API。
- GitHub API：只读数据源，定时同步到 KV 或 D1 快照。
- Markdown：本地回退、初始数据导入和人工备份。

### 项目数据

新增 `projects` 表：

- `id`
- `slug`
- `lang`
- `name`
- `summary`
- `description`
- `body`（项目详情 Markdown）
- `cover`
- `cover_alt`
- `repo_url`
- `demo_url`
- `docs_url`
- `project_type`
- `status`
- `role`
- `year`
- `tags`（JSON 数组）
- `highlights`（JSON 数组）
- `featured`
- `sort_order`
- `visible`
- `owner_id`
- `version`
- `created_at`
- `updated_at`

GitHub 同步字段不能覆盖人工策划字段。同步数据可以放在同一行的独立字段或 `project_repo_meta` 表中，至少包含：

- `stars`
- `forks`
- `language`
- `pushed_at`
- `latest_release`
- `synced_at`
- `sync_error`

新增 `project_settings` 或复用 `site_content` 保存中英文项目页标题、介绍和筛选文案。

### 网摘数据

扩展 `links` 表：

- `icon_url`
- `link_type`
- `tags`（JSON 数组）
- `featured`
- `sort_order`
- `visible`
- `status`
- `last_checked_at`
- `last_check_status`

旧字段保持兼容。现有编辑者可以继续增删改网摘；所有者拥有相同权限。

### 权限

新增：

```ts
canManageProjects(user) = user.active && user.role === 'owner'
```

所有项目 API 都在服务端执行权限检查：

| 操作 | reader | editor | owner |
| --- | --- | --- | --- |
| 查看公开项目 | 允许 | 允许 | 允许 |
| 查看后台项目列表 | 拒绝 | 拒绝 | 允许 |
| 新建/编辑/删除项目 | 拒绝 | 拒绝 | 允许 |
| 设置精选、排序、可见性 | 拒绝 | 拒绝 | 允许 |
| 触发 GitHub 元数据同步 | 拒绝 | 拒绝 | 允许 |
| 管理文章 | 拒绝 | 自己的文章 | 全部文章 |
| 管理网摘 | 拒绝 | 允许 | 允许 |
| 管理关于页、成员 | 拒绝 | 拒绝 | 允许 |

前端隐藏菜单只负责体验，不能作为安全边界。未授权直接访问必须返回 401/403。

## 路由与 API

新增：

- `/admin/projects/`
- `/api/projects`
- `/api/projects/[id]`
- 可选：`/api/projects/sync`

`GET /api/projects` 只返回已认证所有者可管理的项目列表，包含版本号和同步状态。

`POST /api/projects` 创建项目。

`PATCH /api/projects/[id]` 使用版本号进行乐观并发控制，更新人工字段。

`DELETE /api/projects/[id]` 采用软删除或设置 `visible = 0`；永久删除只在明确的所有者确认后执行。

`POST /api/projects/sync` 只更新 GitHub 元数据，不修改人工字段。

所有写请求复用现有 `authorizeWrite`，包括 Origin 和 CSRF 检查。

## 页面行为

### 项目页

- 中文和英文项目列表从 D1 读取。
- D1 不可用时，开发环境回退到 Content Collection；生产环境显示可理解的不可用状态并保留旧缓存。
- 项目页改为按请求渲染，编辑后立即生效。
- 精选区使用大卡片或首项突出布局。
- 其他开源仓库单独展示，可筛选语言、状态和是否有演示地址。
- GitHub 元数据显示同步时间；同步过期时显示轻量提示。
- 项目详情页统一显示概览、状态、角色、亮点、技术栈、演示、文档和仓库入口。

### 首页

首页精选项目、项目统计和项目页使用同一个项目查询与同一份 GitHub 快照，消除数量不一致。

### 网摘页

- 我的作品：精选卡片。
- 宝藏网站：桌面两列/三列网格，移动端单列。
- 资料：紧凑列表。
- 顶部显示分类数量和筛选条。
- 卡片显示图标、简介、域名、标签、类型和外部链接状态。
- 描述过长时使用两至三行截断，完整说明在后台和详情入口中保留。

## 文章和后台工作流

按阶段加入：

1. 草稿预览链接。
2. `publish_at` 定时发布字段和 Cron 触发器。
3. 回收站和恢复。
4. 版本历史、差异和恢复。
5. 文章列表与标签分页。
6. 搜索从正文 `LIKE` 逐步迁移到可索引的全文搜索。
7. 内容质量检查：标题、摘要、slug、封面 Alt、外链、代码语言、翻译关联。
8. 图片库分页、未引用图片提示和旧头像清理。

编辑者仍只拥有自己的文章写入权，所有者可以处理全部文章。

## 视觉和文字系统

- 正文保持 16–18px 与约 1.8 行高。
- 辅助标签不低于 12px。
- 中文日期统一为本地化格式，英文日期使用英文格式。
- 统一 AI、GitHub、Cloudflare、Pagefind 等专有名词写法。
- 移动端缩短 Hero，减少首屏空白。
- 项目和网摘无图片时使用基于项目类型、语言或域名的差异化占位图。
- 增加 focus-visible、键盘可用的筛选、图标替代文本和热力图文本摘要。
- 增加 Article、Person、SoftwareSourceCode 和 WebSite JSON-LD。
- 增加项目和文章的分享图数据。

## GitHub 同步与免费额度

短期：

- 恢复 GitHub Actions 工作流。
- 增加同步成功时间、失败原因和旧快照回退。
- 修复构建阶段缓存写入时机，保证数据在页面导入前更新。
- GitHub 仓库抓取补分页和条件请求。

长期：

- 使用独立 Cloudflare Cron Worker 定时读取 GitHub API，写入 KV/D1 快照。
- Pages 构建只处理代码和页面变更，不为仓库数据每日构建。
- 公开页面读取快照并使用 CDN 缓存。

免费额度保护：

- D1 查询分页、索引和缓存。
- 首页只读取最近文章。
- 图片客户端压缩为 WebP/AVIF，清理未引用文件。
- 头像替换时删除旧对象。
- 设定 D1、KV、Workers 请求和 Pages 构建的预警线。
- 每周导出 D1 备份；生产迁移必须有单独检查步骤。

## 验证策略

每个阶段都必须通过：

- 现有 Vitest 单元测试。
- 新增 owner/editor/reader 权限测试。
- 新增项目 CRUD、版本冲突、软删除和同步覆盖测试。
- 新增网摘字段兼容和筛选测试。
- `npx astro check`。
- `npm run test:pages`。
- 构建、Pages 组装和 Pagefind。
- 桌面/移动端首页、文章、项目、网摘和后台截图检查。
- 生产迁移的本地 D1 演练。

项目阶段验收：

- 所有者可以在后台新建、编辑、精选、排序、隐藏项目。
- 编辑者直接访问项目 API 得到 403。
- 项目修改后公开首页和项目页立即变化。
- GitHub 同步不会覆盖人工项目介绍。
- 网摘三种展示模式在中英文和移动端一致。
- D1、KV 或 GitHub API 临时失败时有明确状态且不泄露敏感信息。

