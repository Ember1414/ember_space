# Ember 余烬

一个中英双语的极客风个人博客，采用「技术编辑部 + 视觉杂志」的界面风格。文章在网页后台用 Markdown 写作，发布后全站（首页、列表、标签页、RSS、站内搜索）即时更新，无需重新构建或部署。

## 功能

- **在线写作后台**：Markdown 实时预览、自动保存、24 小时预览链接、定时发布、回收站、版本比较与恢复、内容质量建议
- **成员与权限**：所有者 / 编辑者 / 读者三种角色；所有者可管理成员与邀请，编辑者管理自己的文章
- **账号体系**：账号密码登录 + GitHub OAuth 一键登录，支持头像与显示名设置
- **网址收藏栏**：我的作品 / 宝藏网站 / 资料三类收藏，后台维护、前台展示
- **项目策划**：所有者独立管理简介、详情、封面、精选、排序和可见性；GitHub 元数据只读同步
- **即时发布**：公开页面请求时读取数据库，发布即生效
- **站内搜索**：独立 D1 全文索引、主库即时核验与失败回退；静态页面由 Pagefind 索引
- **免费用量管理**：分页读取、图片压缩与引用保护、旧头像清理、运行状态和加密备份
- **RSS 与 sitemap**、深浅双主题、中英双语路由（中文默认，英文挂 `/en/` 前缀）、响应式与无障碍支持

## 技术栈

- [Astro](https://astro.build)（SSR）+ TypeScript
- [Cloudflare Pages](https://developers.cloudflare.com/pages/) + [D1](https://developers.cloudflare.com/d1/)（SQLite 数据库）+ [KV](https://developers.cloudflare.com/kv/)（图片存储）
- [GitHub Actions](https://github.com/features/actions) CI/CD（测试、类型检查、冒烟测试、部署）
- [Pagefind](https://pagefind.app)（静态页搜索索引）、[giscus](https://giscus.app)（评论，基于 GitHub Discussions）
- 原生 Web Components 风格的渐进增强脚本，无重型前端框架

## 开发与运维

使用 Node.js 22.23.4 或更新版本。安装依赖后，同时运行 `npm run db:migrate` 和 `npm run search:migrate` 应用本地迁移。开发服务按本项目约定使用 `npx astro dev --background`。

运行 `npm test`、`npx astro check`、`npm run build`、`npm run test:pages` 和 `npm run maintenance:check` 验证改动。Pages 冒烟使用隔离的本地内容库、搜索库和维护 Worker，覆盖 Cron、权限、图片、分页及数据库导出恢复。

生产部署、搜索重建和加密备份见 [运维说明](docs/maintenance.md)，升级验收见 [实施进度](docs/superpowers/upgrade-progress.md)。

## 开源协议

[MIT](./LICENSE)
