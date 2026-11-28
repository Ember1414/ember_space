import type { RuntimeEnv } from './db';
import { errorResponse, json } from './auth/http';
import { MAX_IMAGE_BYTES, newImageKey, sniffImageFormat } from './images';
import { imageStorageAvailable, putImage } from './imageStore';

class UploadLimitError extends Error {}

/** Both a declared length and a streaming bound protect multipart parsing. */
export async function uploadContentImage(request: Request, env: RuntimeEnv): Promise<Response> {
  if (!imageStorageAvailable(env)) return errorResponse(503, '图片存储暂时不可用。');
  const maximum = MAX_IMAGE_BYTES + 64 * 1024;
  if (Number(request.headers.get('content-length')) > maximum) return errorResponse(413, '图片不能超过 5MB。');
  if (!request.body) return errorResponse(400, '缺少图片文件。');
  let received = 0;
  let form: FormData;
  try {
    const stream = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > maximum) throw new UploadLimitError();
        controller.enqueue(chunk);
      },
    }));
    form = await new Response(stream, { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
  } catch (error) {
    return error instanceof UploadLimitError || received > maximum
      ? errorResponse(413, '图片不能超过 5MB。') : errorResponse(400, '请求格式无效。');
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return errorResponse(400, '缺少图片文件。');
  if (file.size > MAX_IMAGE_BYTES) return errorResponse(413, '图片不能超过 5MB。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = sniffImageFormat(bytes);
  if (!format) return errorResponse(415, '仅支持 PNG / JPEG / GIF / WebP / AVIF 图片。');
  const key = newImageKey(format);
  await putImage(env, key, bytes, format);
  return json({ url: `/images/${key}`, key }, 201);
}
