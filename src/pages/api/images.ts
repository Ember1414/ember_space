import type { APIContext } from 'astro';
import { authorizeRead, authorizeWrite, errorResponse, json } from '../../lib/auth/http';
import { canUploadImages } from '../../lib/auth/policy';
import { imageStorageAvailable } from '../../lib/imageStore';
import { GalleryCursorError, listGalleryPage } from '../../lib/image-catalog';
import { referencedImageKeys } from '../../lib/image-references';
import { uploadContentImage } from '../../lib/image-upload';

export const prerender = false;

/** 编辑器图片库：列出存储中的图片（仅内容作者）。 */
export async function GET(context: APIContext): Promise<Response> {
  const auth = await authorizeRead(context);
  if (auth instanceof Response) return auth;
  if (!canUploadImages(auth.session.user)) return errorResponse(403, '没有管理图片的权限。');
  if (!imageStorageAvailable(auth.env)) return errorResponse(503, '图片存储暂时不可用。');
  const cursor = context.url.searchParams.get('cursor') || undefined;
  if (cursor && (cursor.length > 2048 || /[\x00-\x1f]/.test(cursor))) return errorResponse(400, '图片分页参数无效。');
  try {
    const page = await listGalleryPage(auth.env, 24, cursor);
    const referenced = await referencedImageKeys(auth.db, page.images.map((image) => image.key));
    return json({ images: page.images.map((image) => ({ ...image, referenced: referenced.has(image.key) })), cursor: page.cursor, indexing: page.indexing === true });
  } catch (error) { return errorResponse(error instanceof GalleryCursorError ? 400 : 503, error instanceof GalleryCursorError ? error.message : '图片库暂时不可用。'); }
}

export async function POST(context: APIContext): Promise<Response> {
  const auth = await authorizeWrite(context);
  if (auth instanceof Response) return auth;
  if (!canUploadImages(auth.session.user)) return errorResponse(403, '没有上传图片的权限。');
  return uploadContentImage(context.request, auth.env);
}
