import type { APIContext } from 'astro';
import { authorizeRead, authorizeWrite, errorResponse, json } from '../../lib/auth/http';
import { canUploadImages } from '../../lib/auth/policy';
import { imageStorageAvailable, listImages } from '../../lib/imageStore';
import { uploadContentImage } from '../../lib/image-upload';

export const prerender = false;

/** 编辑器图片库：列出存储中的图片（仅内容作者）。 */
export async function GET(context: APIContext): Promise<Response> {
  const auth = await authorizeRead(context);
  if (auth instanceof Response) return auth;
  if (!canUploadImages(auth.session.user)) return errorResponse(403, '没有管理图片的权限。');
  if (!imageStorageAvailable(auth.env)) return errorResponse(503, '图片存储暂时不可用。');
  const images = await listImages(auth.env, 200);
  return json({ images });
}

export async function POST(context: APIContext): Promise<Response> {
  const auth = await authorizeWrite(context);
  if (auth instanceof Response) return auth;
  if (!canUploadImages(auth.session.user)) return errorResponse(403, '没有上传图片的权限。');
  return uploadContentImage(context.request, auth.env);
}
