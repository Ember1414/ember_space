/** 图片存储适配层：优先 R2，未开通 R2 时自动回退到 KV（免绑卡方案）。 */
import type { RuntimeEnv } from './db';
import { IMAGE_CONTENT_TYPES, type ImageFormat } from './images';
import { recordImageDeletion, recordImageUpload } from './image-catalog';

export interface ImageObject {
  body: ReadableStream | ArrayBuffer;
  contentType: string;
  etag?: string;
}

const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
};

/** KV 不支持按值携带 metadata；key 由本系统生成且必带扩展名，content-type 可由 key 推导。 */
export function contentTypeFromKey(key: string): string {
  const dot = key.lastIndexOf('.');
  const extension = dot === -1 ? '' : key.slice(dot + 1).toLowerCase();
  return CONTENT_TYPE_BY_EXTENSION[extension] ?? 'application/octet-stream';
}

/** 图片存储是否可用（R2 与 KV 至少绑定其一）。 */
export function imageStorageAvailable(env: RuntimeEnv | null | undefined): boolean {
  return Boolean(env?.IMAGES || env?.IMAGES_KV);
}

export async function putImage(
  env: RuntimeEnv,
  key: string,
  bytes: Uint8Array,
  format: ImageFormat,
): Promise<void> {
  if (env.IMAGES) {
    await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: IMAGE_CONTENT_TYPES[format] } });
  } else if (env.IMAGES_KV) {
    await env.IMAGES_KV.put(key, bytes);
  } else throw new Error('image storage unavailable');
  try { await recordImageUpload(env, key, bytes.byteLength); }
  catch (error) {
    // Generated keys are unique: avoid orphaning an upload when D1 rejects it.
    if (env.IMAGES) await env.IMAGES.delete(key);
    else await env.IMAGES_KV!.delete(key);
    throw error;
  }
}

export async function getImage(env: RuntimeEnv, key: string): Promise<ImageObject | null> {
  if (env.IMAGES) {
    const object = await env.IMAGES.get(key);
    if (!object?.body) return null;
    return {
      body: object.body,
      contentType: object.httpMetadata?.contentType ?? contentTypeFromKey(key),
      etag: object.etag,
    };
  }
  if (env.IMAGES_KV) {
    const bytes = await env.IMAGES_KV.get(key, 'arrayBuffer');
    if (!bytes) return null;
    return { body: bytes, contentType: contentTypeFromKey(key) };
  }
  return null;
}

export interface ImageEntry {
  key: string;
  uploaded?: string;
  size?: number;
}

/** 原始存储分页；管理图库通过 D1 的 listGalleryPage 保证全局时间顺序。 */
export async function listImagePage(env: RuntimeEnv, limit = 24, cursor?: string): Promise<{ images: ImageEntry[]; cursor: string | null }> {
  if (env.IMAGES) {
    const result = await env.IMAGES.list({ limit, ...(cursor ? { cursor } : {}) });
    const images = result.objects
      .map((object) => ({
        key: object.key,
        uploaded: object.uploaded instanceof Date ? object.uploaded.toISOString() : object.uploaded,
        size: object.size,
      }))
      .sort((a, b) => (b.uploaded ?? '').localeCompare(a.uploaded ?? ''));
    return { images, cursor: result.truncated ? result.cursor ?? null : null };
  }
  if (env.IMAGES_KV) {
    const result = await env.IMAGES_KV.list({ limit, ...(cursor ? { cursor } : {}) });
    // 这里只能调整当前存储页的顺序，不能据此保证全局最新在前。
    return { images: result.keys.map((key) => ({ key: key.name })).reverse(), cursor: result.list_complete ? null : result.cursor ?? null };
  }
  return { images: [], cursor: null };
}

/** Compatibility helper for callers that only need the first page. */
export async function listImages(env: RuntimeEnv, limit = 200): Promise<ImageEntry[]> {
  return (await listImagePage(env, limit)).images;
}

export async function deleteImage(env: RuntimeEnv, key: string): Promise<void> {
  if (env.IMAGES) {
    await env.IMAGES.delete(key);
  } else if (env.IMAGES_KV) {
    await env.IMAGES_KV.delete(key);
  } else throw new Error('image storage unavailable');
  await recordImageDeletion(env, key);
}
