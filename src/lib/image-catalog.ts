import type { RuntimeEnv } from './db';
import type { ImageEntry } from './imageStore';
import { isValidImageKey } from './images';

export class GalleryCursorError extends Error {
  constructor() { super('图片分页参数无效，请重新打开图库。'); }
}
function storageKind(env: RuntimeEnv): string { return env.IMAGES ? 'R2' : 'KV'; }
function legacySortDate(key: string): string {
  const month = /^(\d{4})\/(\d{2})\//.exec(key);
  return month ? `${month[1]}-${month[2]}-01T00:00:00.000Z` : '1970-01-01T00:00:00.000Z';
}

export async function recordImageUpload(env: RuntimeEnv, key: string, size: number): Promise<void> {
  if (!env.DB) return;
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO image_catalog (storage, key, uploaded_at, sort_at, byte_size) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(storage, key) DO UPDATE SET uploaded_at = excluded.uploaded_at, sort_at = excluded.sort_at,
      byte_size = excluded.byte_size, deleted_at = NULL`).bind(storageKind(env), key, now, now, size).run();
}

export async function recordImageDeletion(env: RuntimeEnv, key: string): Promise<void> {
  if (!env.DB) return;
  // Keep a tombstone so an eventually consistent storage listing cannot revive it.
  await env.DB.prepare(`INSERT INTO image_catalog (storage, key, sort_at, deleted_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(storage, key) DO UPDATE SET deleted_at = excluded.deleted_at`)
    .bind(storageKind(env), key, legacySortDate(key), new Date().toISOString()).run();
}

/** Discover at most 200 existing objects per request; uploads are indexed immediately. */
async function discoverLegacyImages(env: RuntimeEnv): Promise<boolean> {
  const db = env.DB!;
  const storage = storageKind(env);
  await db.prepare('INSERT OR IGNORE INTO image_catalog_progress (storage) VALUES (?)').bind(storage).run();
  const state = await db.prepare('SELECT cursor, complete FROM image_catalog_progress WHERE storage = ?')
    .bind(storage).first<{ cursor: string | null; complete: number }>();
  if (state?.complete) return true;
  const options = { limit: 200, ...(state?.cursor ? { cursor: state.cursor } : {}) };
  let objects: { key: string; uploaded?: string; size?: number }[];
  let cursor: string | null;
  if (env.IMAGES) {
    const page = await env.IMAGES.list(options);
    objects = page.objects.map((object) => ({ ...object, uploaded: object.uploaded instanceof Date ? object.uploaded.toISOString() : object.uploaded }));
    cursor = page.truncated ? page.cursor ?? null : null;
    if (page.truncated && !cursor) throw new Error('Image listing cursor is missing');
  } else if (env.IMAGES_KV) {
    const page = await env.IMAGES_KV.list(options);
    objects = page.keys.map((item) => ({ key: item.name }));
    cursor = page.list_complete ? null : page.cursor ?? null;
    if (!page.list_complete && !cursor) throw new Error('Image listing cursor is missing');
  } else throw new Error('Image storage unavailable');
  const records = objects.filter((object) => isValidImageKey(object.key)).map((object) => {
    const uploaded = object.uploaded && Number.isFinite(Date.parse(object.uploaded)) ? new Date(object.uploaded).toISOString() : null;
    return { key: object.key, uploaded, sortAt: uploaded ?? legacySortDate(object.key), size: object.size ?? null };
  });
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO image_catalog (storage, key, uploaded_at, sort_at, byte_size)
      SELECT ?, json_extract(value, '$.key'), json_extract(value, '$.uploaded'), json_extract(value, '$.sortAt'), json_extract(value, '$.size')
      FROM json_each(?)`).bind(storage, JSON.stringify(records)),
    db.prepare(`UPDATE image_catalog_progress SET cursor = ?, complete = ?
      WHERE storage = ? AND complete = 0 AND cursor IS ?`).bind(cursor, cursor ? 0 : 1, storage, state?.cursor ?? null),
  ]);
  const current = await db.prepare('SELECT complete FROM image_catalog_progress WHERE storage = ?').bind(storage).first<{ complete: number }>();
  return Boolean(current?.complete);
}

interface GalleryCursor { storage: string; at: string; key: string; }
function readCursor(value: string, storage: string): GalleryCursor {
  try {
    const cursor = JSON.parse(atob(value)) as GalleryCursor;
    if (cursor.storage !== storage || typeof cursor.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cursor.at)
      || typeof cursor.key !== 'string' || !isValidImageKey(cursor.key)) throw new Error();
    return cursor;
  } catch { throw new GalleryCursorError(); }
}

export async function listGalleryPage(env: RuntimeEnv, limit = 24, cursor?: string): Promise<{ images: ImageEntry[]; cursor: string | null; indexing?: boolean }> {
  if (!env.DB) throw new Error('Image catalog unavailable');
  const storage = storageKind(env);
  const after = cursor ? readCursor(cursor, storage) : null;
  if (!await discoverLegacyImages(env)) return { images: [], cursor: null, indexing: true };
  const rows = await env.DB.prepare(`SELECT key, uploaded_at AS uploaded, byte_size AS size, sort_at AS sortAt
    FROM image_catalog WHERE storage = ? AND deleted_at IS NULL
    ${after ? 'AND (sort_at < ? OR (sort_at = ? AND key < ?))' : ''}
    ORDER BY sort_at DESC, key DESC LIMIT ?`)
    .bind(storage, ...(after ? [after.at, after.at, after.key] : []), limit + 1)
    .all<{ key: string; uploaded: string | null; size: number | null; sortAt: string }>();
  const visible = rows.results.slice(0, limit);
  const last = visible.at(-1);
  return { images: visible.map((row) => ({ key: row.key, ...(row.uploaded ? { uploaded: row.uploaded } : {}), ...(row.size !== null ? { size: row.size } : {}) })),
    cursor: rows.results.length > limit && last ? btoa(JSON.stringify({ storage, at: last.sortAt, key: last.key })) : null };
}
