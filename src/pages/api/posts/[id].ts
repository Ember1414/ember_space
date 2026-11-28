import type { APIRoute } from 'astro';
import {
  findManagedPost,
  moveManagedPost,
  serializeManagedPost,
  updateManagedPost,
} from '../../../lib/admin-posts';
import {
  authorizeRead,
  authorizeWrite,
  errorResponse,
  json,
  POST_JSON_BODY_LIMIT_BYTES,
  readJsonObject,
} from '../../../lib/auth/http';
import { canDeletePost, canEditPost, canSetPostStatus } from '../../../lib/auth/policy';
import { parseExpectedVersion, parsePostInput } from '../../../lib/posts/input';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  try {
    const auth = await authorizeRead(context);
    if (auth instanceof Response) return auth;
    const post = await findManagedPost(auth.db, context.params.id ?? '');
    if (!post || post.deletedAt) return errorResponse(404, '文章不存在或已移至回收站。');
    if (!canEditPost(auth.session.user, post)) return errorResponse(403, '没有读取此草稿的权限。');
    return json({ post: serializeManagedPost(post) });
  } catch {
    return errorResponse(500, '文章读取失败。');
  }
};

export const PATCH: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    const id = context.params.id ?? '';
    const existing = await findManagedPost(auth.db, id);
    if (!existing) return errorResponse(404, '文章不存在。');
    if (!canEditPost(auth.session.user, existing)) return errorResponse(403, '没有编辑此文章的权限。');
    const body = await readJsonObject(context.request, POST_JSON_BODY_LIMIT_BYTES);
    if (!body) return errorResponse(400, '请求格式无效。');
    const expectedVersion = parseExpectedVersion(body.expectedVersion);
    if (!expectedVersion.ok) return errorResponse(400, expectedVersion.error);
    const now = new Date().toISOString();
    if (body.action === 'restore') {
      if (!existing.deletedAt) return errorResponse(409, '文章不在回收站中。');
      const restored = await moveManagedPost(auth.db, { id, expectedVersion: expectedVersion.value, now,
        userId: auth.session.user.id, owner: auth.session.user.role === 'owner' }, true);
      return restored ? json({ ok: true }) : errorResponse(409, '文章或权限已变更，请刷新后重试。');
    }
    if (existing.deletedAt) return errorResponse(409, '请先从回收站恢复文章。');
    const parsed = parsePostInput({
      title: existing.title,
      slug: existing.slug,
      description: existing.description,
      body: existing.body,
      pubDate: existing.pubDate,
      tags: (() => { try { return JSON.parse(existing.tags); } catch { return []; } })(),
      lang: existing.lang,
      cover: existing.cover,
      coverAlt: existing.coverAlt,
      featured: Boolean(existing.featured),
      series: existing.series,
      translationKey: existing.translationKey,
      status: existing.status,
      publishAt: existing.publishAt,
      ...body,
      updatedDate: now,
    });
    if (!parsed.ok) return errorResponse(400, parsed.error);
    const post = parsed.value;
    if (post.publishAt && post.publishAt !== existing.publishAt && post.publishAt <= now) {
      return errorResponse(400, '定时发布时间应晚于当前时间。');
    }
    if (!canSetPostStatus(auth.session.user, existing, post.status)) {
      return errorResponse(403, '没有设置此文章状态的权限。');
    }
    const owner = auth.session.user.role === 'owner';
    const updated = await updateManagedPost(auth.db, post, {
      id,
      expectedVersion: expectedVersion.value,
      now,
      userId: auth.session.user.id,
      owner,
    });
    if (!updated) {
      return errorResponse(409, '文章已被其他人修改，或账号权限已变更，请刷新后重试。');
    }
    return json({
      id,
      post: {
        id,
        ...post,
        version: expectedVersion.value + 1,
        updatedDate: now,
        content: post.body,
        authorId: existing.authorId,
        createdAt: existing.createdAt,
        updatedAt: now,
      },
    });
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint/i.test(error.message)) return errorResponse(409, 'Slug 已被其他文章使用。');
    return errorResponse(500, '文章保存失败，请稍后重试。');
  }
};

export const DELETE: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    const id = context.params.id ?? '';
    const existing = await findManagedPost(auth.db, id);
    if (!existing) return errorResponse(404, '文章不存在。');
    if (!canDeletePost(auth.session.user, existing)) return errorResponse(403, '没有删除此文章的权限。');
    const body = await readJsonObject(context.request);
    const version = parseExpectedVersion(body?.expectedVersion);
    if (!version.ok) return errorResponse(400, version.error);
    if (body?.permanent === true) {
      if (auth.session.user.role !== 'owner') return errorResponse(403, '只有所有者可以永久删除文章。');
      if (!existing.deletedAt) return errorResponse(409, '请先将文章移至回收站。');
      const removed = await auth.db.prepare(`DELETE FROM posts WHERE id = ? AND version = ? AND deleted_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'owner' AND active = 1) RETURNING id`)
        .bind(id, version.value, auth.session.user.id).first<{ id: string }>();
      return removed ? json({ ok: true }) : errorResponse(409, '文章或权限已变更，请刷新后重试。');
    }
    const moved = await moveManagedPost(auth.db, { id, expectedVersion: version.value, now: new Date().toISOString(),
      userId: auth.session.user.id, owner: auth.session.user.role === 'owner' }, false);
    if (!moved) return errorResponse(409, '文章或权限已变更，请刷新后重试。');
    return json({ ok: true });
  } catch {
    return errorResponse(500, '文章删除失败。');
  }
};
