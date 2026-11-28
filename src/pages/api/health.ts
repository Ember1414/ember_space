import type { APIRoute } from 'astro';
import { authorizeRead, errorResponse, json } from '../../lib/auth/http';
import { getGitHubSyncStatus } from '../../lib/github-sync';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  const auth = await authorizeRead(context, 'owner');
  if (auth instanceof Response) return auth;
  try {
    const [posts, projects, links, github, queue, revisions] = await Promise.all([
      auth.db.prepare(`SELECT count(*) AS total, coalesce(sum(status = 'published' AND deleted_at IS NULL), 0) AS published,
        coalesce(sum(deleted_at IS NOT NULL), 0) AS trashed,
        coalesce(sum(length(CAST(body AS BLOB))), 0) AS bodyBytes FROM posts`).first(),
      auth.db.prepare('SELECT count(*) AS total, coalesce(sum(visible = 1), 0) AS visible FROM projects').first(),
      auth.db.prepare("SELECT count(*) AS total, coalesce(sum(visible = 1 AND status <> 'archived'), 0) AS visible FROM links").first(),
      getGitHubSyncStatus(auth.db),
      auth.db.prepare('SELECT count(*) AS pending, min(enqueued_at) AS oldest FROM search_index_queue').first(),
      auth.db.prepare('SELECT count(*) AS total, coalesce(sum(length(CAST(snapshot AS BLOB))), 0) AS bytes FROM post_revisions').first(),
    ]);
    const contentBytes = Number((posts as { bodyBytes?: number } | null)?.bodyBytes ?? 0) + Number((revisions as { bytes?: number } | null)?.bytes ?? 0);
    const reminders = contentBytes >= 250 * 1024 * 1024 ? ['正文和历史版本已超过维护提醒线，请在 Cloudflare 控制台核对 D1 实际用量。'] : [];
    return json({ ok: true, checkedAt: new Date().toISOString(), posts, projects, links, github, revisions, reminders,
      search: { bound: Boolean(auth.env.SEARCH_DB), queue },
      imageStorage: auth.env.IMAGES ? 'R2' : auth.env.IMAGES_KV ? 'KV' : null });
  } catch { return errorResponse(503, '运行状态读取失败，请检查 D1 绑定和迁移记录。'); }
};
