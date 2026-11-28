import type { APIRoute } from 'astro';
import {
  MANAGED_POST_SUMMARY_COLUMNS,
  serializeManagedPostSummary,
  type ManagedPostSummaryRow,
} from '../../../lib/admin-posts';
import {
  authorizeRead,
  authorizeWrite,
  errorResponse,
  json,
  POST_JSON_BODY_LIMIT_BYTES,
  readJsonObject,
} from '../../../lib/auth/http';
import { canCreatePost, canSetPostStatus } from '../../../lib/auth/policy';
import { parsePostInput } from '../../../lib/posts/input';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  try {
    const auth = await authorizeRead(context);
    if (auth instanceof Response) return auth;
    if (auth.session.user.role === 'reader') return errorResponse(403, '没有访问后台内容的权限。');
    const owner = auth.session.user.role === 'owner';
    const trash = context.url.searchParams.get('trash') === 'true';
    const requestedPage = Number(context.url.searchParams.get('page') || 1);
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, 100000) : 1;
    const status = context.url.searchParams.get('status');
    const where = `p.deleted_at IS ${trash ? 'NOT NULL' : 'NULL'} ${owner ? '' : 'AND p.author_id = ?'}
      ${!trash && ['draft', 'published', 'archived'].includes(status || '') ? 'AND p.status = ?' : ''}
      ${!trash && status === 'scheduled' ? "AND p.status = 'draft' AND p.publish_at IS NOT NULL" : ''}`;
    const bindings = [...(owner ? [] : [auth.session.user.id]),
      ...(!trash && ['draft', 'published', 'archived'].includes(status || '') ? [status] : [])];
    const [rows, count, stats] = await Promise.all([
      auth.db.prepare(
      `SELECT ${MANAGED_POST_SUMMARY_COLUMNS} FROM posts p LEFT JOIN users u ON u.id = p.author_id
       WHERE ${where} ORDER BY p.updated_at DESC, p.id LIMIT 30 OFFSET ?`,
      ).bind(...bindings, (page - 1) * 30).all<ManagedPostSummaryRow>(),
      auth.db.prepare(`SELECT count(*) AS total FROM posts p WHERE ${where}`).bind(...bindings).first<{ total: number }>(),
      auth.db.prepare(`SELECT count(*) AS total, coalesce(sum(status = 'published'), 0) AS published,
        coalesce(sum(status = 'draft'), 0) AS drafts FROM posts WHERE deleted_at IS NULL ${owner ? '' : 'AND author_id = ?'}`)
        .bind(...(owner ? [] : [auth.session.user.id])).first(),
    ]);
    return json({ posts: rows.results.map(serializeManagedPostSummary), stats, page, pageSize: 30, total: count?.total ?? 0 });
  } catch {
    return errorResponse(500, '文章列表读取失败。');
  }
};

export const POST: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    if (!canCreatePost(auth.session.user)) return errorResponse(403, '没有新建文章的权限。');
    const body = await readJsonObject(context.request, POST_JSON_BODY_LIMIT_BYTES);
    if (!body) return errorResponse(400, '请求格式无效。');
    const parsed = parsePostInput(body);
    if (!parsed.ok) return errorResponse(400, parsed.error);
    const post = parsed.value;
    if (!canSetPostStatus(auth.session.user, { authorId: auth.session.user.id, status: 'draft' }, post.status)) {
      return errorResponse(403, '没有设置此文章状态的权限。');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    if (post.publishAt && post.publishAt <= now) return errorResponse(400, '定时发布时间应晚于当前时间。');
    const created = await auth.db.prepare(
      `INSERT INTO posts (id, slug, title, description, body, pub_date, updated_date, tags, lang,
        cover, cover_alt, featured, series, translation_key, status, publish_at, author_id, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM users WHERE id = ? AND active = 1 AND role IN ('owner', 'editor')
       ) RETURNING id`,
    ).bind(
      id, post.slug, post.title, post.description, post.body, post.pubDate, null,
      JSON.stringify(post.tags), post.lang, post.cover, post.coverAlt, post.featured ? 1 : 0,
      post.series, post.translationKey, post.status, post.publishAt ?? null, auth.session.user.id, now, now,
      auth.session.user.id,
    ).first<{ id: string }>();
    if (!created) {
      return errorResponse(409, '账号状态或权限已变更，请重新登录。');
    }
    return json({
      id,
      post: {
        id,
        ...post,
        version: 1,
        updatedDate: null,
        content: post.body,
        authorId: auth.session.user.id,
        createdAt: now,
        updatedAt: now,
      },
    }, 201);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint/i.test(error.message)) return errorResponse(409, 'Slug 已被其他文章使用。');
    return errorResponse(500, '文章保存失败，请稍后重试。');
  }
};
