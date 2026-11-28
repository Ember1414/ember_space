import type { APIRoute } from 'astro';
import { findManagedPost, serializeManagedPost, updateManagedPost } from '../../../../lib/admin-posts';
import { authorizeRead, authorizeWrite, errorResponse, json, readJsonObject } from '../../../../lib/auth/http';
import { canEditPost } from '../../../../lib/auth/policy';
import { parseExpectedVersion, parsePostInput } from '../../../../lib/posts/input';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  const auth = await authorizeRead(context);
  if (auth instanceof Response) return auth;
  try {
    const post = await findManagedPost(auth.db, context.params.id ?? '');
    if (!post || post.deletedAt) return errorResponse(404, '文章不存在。');
    if (!canEditPost(auth.session.user, post)) return errorResponse(403, '没有查看此文章历史的权限。');
    const requested = context.url.searchParams.get('version');
    if (requested !== null) {
      const version = parseExpectedVersion(Number(requested));
      if (!version.ok) return errorResponse(400, version.error);
      const row = await auth.db.prepare('SELECT snapshot, saved_at AS savedAt FROM post_revisions WHERE post_id = ? AND version = ?')
        .bind(post.id, version.value).first<{ snapshot: string; savedAt: string }>();
      return row ? json({ revision: { version: version.value, savedAt: row.savedAt, ...JSON.parse(row.snapshot) } })
        : errorResponse(404, '此版本已过期或不存在。');
    }
    const rows = await auth.db.prepare(`SELECT version, saved_at AS savedAt, json_extract(snapshot, '$.title') AS title
      FROM post_revisions WHERE post_id = ? ORDER BY version DESC LIMIT 20`).bind(post.id).all();
    return json({ revisions: rows.results });
  } catch { return errorResponse(500, '版本历史读取失败。'); }
};

export const POST: APIRoute = async (context) => {
  const auth = await authorizeWrite(context);
  if (auth instanceof Response) return auth;
  try {
    const post = await findManagedPost(auth.db, context.params.id ?? '');
    if (!post || post.deletedAt) return errorResponse(404, '文章不存在。');
    if (!canEditPost(auth.session.user, post)) return errorResponse(403, '没有恢复此文章版本的权限。');
    const body = await readJsonObject(context.request);
    const expected = parseExpectedVersion(body?.expectedVersion);
    const revision = parseExpectedVersion(body?.revisionVersion);
    if (!expected.ok || !revision.ok) return errorResponse(400, '版本号无效，请刷新后重试。');
    const row = await auth.db.prepare('SELECT snapshot FROM post_revisions WHERE post_id = ? AND version = ?')
      .bind(post.id, revision.value).first<{ snapshot: string }>();
    if (!row) return errorResponse(404, '此版本已过期或不存在。');
    const parsed = parsePostInput({ ...JSON.parse(row.snapshot), status: post.status, publishAt: post.publishAt });
    if (!parsed.ok) return errorResponse(400, parsed.error);
    const now = new Date().toISOString();
    const updated = await updateManagedPost(auth.db, parsed.value, { id: post.id, expectedVersion: expected.value, now,
      userId: auth.session.user.id, owner: auth.session.user.role === 'owner' });
    if (!updated) return errorResponse(409, '文章或权限已变更，请刷新后重试。');
    const current = await findManagedPost(auth.db, post.id);
    return json({ post: current && serializeManagedPost(current) });
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint/i.test(error.message)) return errorResponse(409, '历史版本的 Slug 已被其他文章使用。');
    return errorResponse(500, '版本恢复失败。');
  }
};
