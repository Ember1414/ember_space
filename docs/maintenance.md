# 同步、部署与备份

## GitHub 数据

项目的名称、简介、详情、亮点、标签、精选和排序保存在 `projects`。GitHub 抓取结果只写入 `external_snapshots`，任务状态写入 `maintenance_jobs`。同步不会写入项目策划内容，也不会修改任何 GitHub 仓库。

公开首页、项目列表、详情共用 D1 快照。D1 快照不存在或损坏时使用仓库内 JSON 作为初始回退。仓库采用分页与 ETag 条件请求；最多处理 1000 个仓库，超过上限保留旧快照并记录错误。最多为 20 个公开策划项目读取最新 Release。仓库抓取与贡献抓取分别保留上次成功结果。

`ember-maintenance` 是独立的 Cron Worker，每 6 小时运行一次。仓库同步不再触发每日 Pages 构建。第一次部署后，所有者可以在「后台 → 项目 → 同步 GitHub 数据」立即触发同步，并查看成功时间、仓库数量和失败原因。任务有互斥锁及 5 分钟冷却，避免重复请求。

贡献图来自现有的公开贡献数据服务；仓库和 Release 来自 GitHub 公开 REST API。无需 GitHub 写入权限或新增 GitHub Token。

本地检查 Worker（不会发布）：

```sh
npm run maintenance:check
```

部署配置位于 `workers/wrangler.jsonc`，和 Pages 使用同一个 D1 数据库。类型由 Wrangler 生成。Cloudflare 发布令牌需要 Pages、Workers Scripts 和 D1 的相应发布权限；这与 GitHub OAuth 权限无关。

## 部署顺序

`Deploy` 工作流只在推送 main 或人工触发时运行：

1. 单元测试、类型检查、本地迁移、构建与 Pages/D1 冒烟。
2. Worker 打包演练。
3. 记录生产 D1 的 Time Travel 恢复点。
4. 应用生产 D1 迁移。
5. 部署 Pages 和维护 Worker。

迁移失败会阻止新页面发布。恢复点是书签，不是独立数据库备份；可恢复时间窗口以 Cloudflare 账户当前 D1 方案为准。书签保存在该次工作流的 Artifact 中，不包含文章、用户或会话数据。

本地开发应用迁移：

```sh
npm run db:migrate
```

## 每周加密备份

在 GitHub 仓库 Secrets 中配置 `D1_BACKUP_PASSPHRASE`，至少 32 个字符，并在密码管理器中保留一份。已有 `CLOUDFLARE_API_TOKEN` 需要 D1 导出权限。

`Encrypted D1 backup` 每周运行，也支持手动触发。SQL 先写入 Runner 的私有临时目录，使用 scrypt 派生密钥与 AES-256-GCM 加密，再上传加密文件和校验和。正文 SQL 在退出时清理，Artifact 保留 28 天。备份口令不会作为命令参数或日志输出。未配置口令时备份任务会明确失败，不会上传明文数据库。

下载 `database.sql.enc` 后，在本地环境中设置同一个 `D1_BACKUP_PASSPHRASE`，再解密到一个尚不存在的文件：

```sh
node scripts/backup-crypto.mjs decrypt database.sql.enc restored.sql
```

解密会校验内容是否被修改，失败时不产生可用输出，也不会覆盖已有文件。恢复到生产前，先在独立的本地数据库中验证 `restored.sql`；数据库恢复与覆盖属于单独操作，不在自动部署流程中执行。

## 运行状态与图片

所有者在「个人设置 → 站点运行状态」可以查看数据库连通性、文章/项目/网摘数量、正文大小、图片存储方式和 GitHub 同步情况。正文大小不等同于 D1 账单用量，实际存储和请求额度仍以 Cloudflare 控制台为准。

项目封面上传仅所有者可用。项目封面和文章图片共用现有 R2/KV 存储，PNG/JPEG 会在浏览器压缩为长边不超过 1600px 的 WebP；如果转换没有减小文件则保留原图。GIF、WebP、AVIF 保留原文件。服务端依然按流限制请求大小并检查实际图片格式，不依赖客户端压缩提供安全边界。

仍被文章（包括草稿）、项目、头像或关于页引用的图片不能从图片库直接删除。需要先在有权限的内容管理页面移除引用，再清理图片。
