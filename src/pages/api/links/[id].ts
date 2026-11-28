import type { APIRoute } from 'astro';
import { authorizeWrite, errorResponse, json, POST_JSON_BODY_LIMIT_BYTES, readJsonObject } from '../../../lib/auth/http';
import { canManageLinks } from '../../../lib/auth/policy';
import { getLinkById, parseLinkInput } from '../../../lib/links';

export const prerender = false;

export const PATCH: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    if (!canManageLinks(auth.session.user)) return errorResponse(403, '没有管理网址的权限。');
    const id = context.params.id ?? '';
    const existing = await getLinkById(auth.db, id);
    if (!existing) return errorResponse(404, '网址不存在。');
    const body = await readJsonObject(context.request, POST_JSON_BODY_LIMIT_BYTES);
    if (!body) return errorResponse(400, '请求格式无效。');
    const parsed = parseLinkInput({ ...existing, ...body });
    if (!parsed.ok) return errorResponse(400, parsed.error);
    const now = new Date().toISOString();
    await auth.db.prepare(
      `UPDATE links SET title = ?, url = ?, description = ?, category = ?, icon_url = ?, link_type = ?,
       tags = ?, featured = ?, sort_order = ?, visible = ?, status = ?, updated_at = ? WHERE id = ?`,
    ).bind(parsed.value.title, parsed.value.url, parsed.value.description, parsed.value.category,
      parsed.value.iconUrl, parsed.value.linkType, JSON.stringify(parsed.value.tags), parsed.value.featured ? 1 : 0,
      parsed.value.sortOrder, parsed.value.visible ? 1 : 0, parsed.value.status, now, id).run();
    return json({ id, link: { ...existing, ...parsed.value, updatedAt: now } });
  } catch {
    return errorResponse(500, '保存失败，请稍后重试。');
  }
};

export const DELETE: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    if (!canManageLinks(auth.session.user)) return errorResponse(403, '没有管理网址的权限。');
    const id = context.params.id ?? '';
    const result = await auth.db.prepare('DELETE FROM links WHERE id = ?').bind(id).run();
    if (!Number(result.meta.changes ?? 0)) return errorResponse(404, '网址不存在。');
    return json({ ok: true });
  } catch {
    return errorResponse(500, '删除失败，请稍后重试。');
  }
};
