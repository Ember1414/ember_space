import type { APIContext } from 'astro';
import { authorizeWrite, errorResponse, json } from '../../lib/auth/http';
import { isValidImageKey, newImageKey, sniffImageFormat } from '../../lib/images';
import { deleteImage, imageStorageAvailable, putImage } from '../../lib/imageStore';
import { isImageReferenced } from '../../lib/image-references';
import { readImageUploadFile } from '../../lib/image-upload';

export const prerender = false;

// 头像在客户端已压缩为 256×256，服务端再收紧到 2MB
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export async function POST(context: APIContext): Promise<Response> {
  const auth = await authorizeWrite(context);
  if (auth instanceof Response) return auth;
  if (!imageStorageAvailable(auth.env)) return errorResponse(503, '图片存储暂时不可用。');

  const file = await readImageUploadFile(context.request, AVATAR_MAX_BYTES);
  if (file instanceof Response) return file;

  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = sniffImageFormat(bytes);
  if (!format || format === 'gif' || format === 'avif') {
    return errorResponse(415, '头像仅支持 PNG / JPEG / WebP 格式。');
  }

  const userId = auth.session.user.id;
  const previous = await auth.db.prepare('SELECT avatar_url AS url FROM users WHERE id = ?').bind(userId).first<{ url: string | null }>();
  if (!previous) return errorResponse(409, '账号状态已变更。');
  const key = newImageKey(format, { kind: 'avatar', userId });
  await putImage(auth.env, key, bytes, format);

  const url = `/images/${key}`;
  const updated = await auth.db.prepare('UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ? AND avatar_url IS ? AND active = 1 RETURNING id')
    .bind(url, new Date().toISOString(), userId, previous.url).first<{ id: string }>();
  if (!updated) {
    await deleteImage(auth.env, key);
    return errorResponse(409, '头像或账号状态已变更，请刷新后重试。');
  }
  // Only remove an unreferenced object in this user's own avatar namespace.
  const oldKey = previous.url?.startsWith(`/images/avatars/${userId}/`) ? previous.url.slice('/images/'.length) : null;
  if (oldKey && isValidImageKey(oldKey)) {
    try { if (!await isImageReferenced(auth.db, oldKey)) await deleteImage(auth.env, oldKey); }
    catch { console.warn(JSON.stringify({ event: 'old_avatar_cleanup_deferred' })); }
  }
  return json({ url }, 201);
}
