import type { APIRoute } from 'astro';
import { authorizeRead, errorResponse, json } from '../../lib/auth/http';
import { getGitHubSyncStatus } from '../../lib/github-sync';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  const auth = await authorizeRead(context, 'owner');
  if (auth instanceof Response) return auth;
  try {
    const [posts, projects, links, github] = await Promise.all([
      auth.db.prepare(`SELECT count(*) AS total, coalesce(sum(status = 'published'), 0) AS published,
        coalesce(sum(length(CAST(body AS BLOB))), 0) AS bodyBytes FROM posts`).first(),
      auth.db.prepare('SELECT count(*) AS total, coalesce(sum(visible = 1), 0) AS visible FROM projects').first(),
      auth.db.prepare("SELECT count(*) AS total, coalesce(sum(visible = 1 AND status <> 'archived'), 0) AS visible FROM links").first(),
      getGitHubSyncStatus(auth.db),
    ]);
    return json({ ok: true, checkedAt: new Date().toISOString(), posts, projects, links, github,
      imageStorage: auth.env.IMAGES ? 'R2' : auth.env.IMAGES_KV ? 'KV' : null });
  } catch { return errorResponse(503, '运行状态读取失败，请检查 D1 绑定和迁移记录。'); }
};
