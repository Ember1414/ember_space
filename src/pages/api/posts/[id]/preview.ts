import type { APIRoute } from 'astro';
import { findManagedPost } from '../../../../lib/admin-posts';
import { authorizeWrite, errorResponse, json } from '../../../../lib/auth/http';
import { canEditPost } from '../../../../lib/auth/policy';
import { createPostPreview } from '../../../../lib/post-workflow';

export const prerender = false;

export const POST: APIRoute = async (context) => {
  const auth = await authorizeWrite(context);
  if (auth instanceof Response) return auth;
  try {
    const post = await findManagedPost(auth.db, context.params.id ?? '');
    if (!post || post.deletedAt) return errorResponse(404, '文章不存在。');
    if (!canEditPost(auth.session.user, post)) return errorResponse(403, '没有预览此文章的权限。');
    const preview = await createPostPreview(auth.db, post.id, auth.session.user.id);
    if (!preview) return errorResponse(409, '文章或权限已变更，请刷新后重试。');
    return json({ path: `/preview/${preview.token}/`, expiresAt: preview.expiresAt });
  } catch { return errorResponse(500, '预览链接生成失败。'); }
};

export const DELETE: APIRoute = async (context) => {
  const auth = await authorizeWrite(context);
  if (auth instanceof Response) return auth;
  try {
    const post = await findManagedPost(auth.db, context.params.id ?? '');
    if (!post) return errorResponse(404, '文章不存在。');
    if (!canEditPost(auth.session.user, post)) return errorResponse(403, '没有撤销此文章预览的权限。');
    await auth.db.prepare(`DELETE FROM post_preview_tokens WHERE post_id = ?${auth.session.user.role === 'owner' ? '' : ' AND created_by = ?'}`)
      .bind(post.id, ...(auth.session.user.role === 'owner' ? [] : [auth.session.user.id])).run();
    return json({ ok: true });
  } catch { return errorResponse(500, '撤销预览链接失败。'); }
};
