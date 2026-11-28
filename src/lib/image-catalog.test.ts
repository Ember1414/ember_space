import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import type { D1DatabaseLike, D1PreparedStatementLike, RuntimeEnv } from './db';
import { listGalleryPage } from './image-catalog';
import { putImage, deleteImage } from './imageStore';

const databases: DatabaseSync[] = [];
function database(): D1DatabaseLike {
  const sql = new DatabaseSync(':memory:'); databases.push(sql);
  const directory = new URL('../../migrations/', import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(file, directory), 'utf8'));
  const prepare = (query: string, parameters: SQLInputValue[] = []): D1PreparedStatementLike => ({
    bind: (...values) => prepare(query, values as SQLInputValue[]),
    first: async <T>() => (sql.prepare(query).get(...parameters) as T | undefined) ?? null,
    all: async <T>() => ({ results: sql.prepare(query).all(...parameters) as T[], success: true, meta: {} }),
    run: async () => ({ results: [], success: true, meta: { changes: Number(sql.prepare(query).run(...parameters).changes) } }),
  });
  let transaction: Promise<unknown> = Promise.resolve();
  return { prepare, batch: (statements) => {
    const result = transaction.then(async () => {
    sql.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.run()); sql.exec('COMMIT'); return results; }
    catch (error) { sql.exec('ROLLBACK'); throw error; }
    });
    transaction = result.catch(() => undefined);
    return result;
  } };
}
afterEach(() => databases.splice(0).forEach((sql) => sql.close()));
const key = (index: number) => `2026/11/00000000-0000-4000-8000-${String(index).padStart(12, '0')}.png`;
function storage(kind: 'R2' | 'KV', count = 53) {
  const objects = new Map(Array.from({ length: count }, (_, index) => [key(index), new Date(Date.UTC(2026, 10, index % 28 + 1))]));
  const list = async (options?: { cursor?: string; limit?: number }) => {
    const offset = Number(options?.cursor ?? 0);
    const ordered = [...objects].sort(([a], [b]) => a.localeCompare(b));
    const page = ordered.slice(offset, offset + (options?.limit ?? 200));
    const more = offset + page.length < ordered.length;
    return { keys: page.map(([name]) => ({ name })), list_complete: !more,
      objects: page.map(([key, uploaded]) => ({ key, uploaded, size: 100 })), truncated: more,
      ...(more ? { cursor: String(offset + page.length) } : {}) };
  };
  const store = { list, put: async (name: string) => { objects.set(name, new Date()); }, delete: async (name: string) => { objects.delete(name); }, get: async () => null };
  const env: RuntimeEnv = { DB: database(), ...(kind === 'R2' ? { IMAGES: store } : { IMAGES_KV: store }) };
  return { env, objects };
}

it('orders the whole R2 catalog by upload time and paginates with no gaps', async () => {
  const { env, objects } = storage('R2');
  const expected = [...objects].sort(([ak, ad], [bk, bd]) => bd.getTime() - ad.getTime() || bk.localeCompare(ak)).map(([key]) => key);
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page = await listGalleryPage(env, 24, cursor ?? undefined);
    seen.push(...page.images.map((image) => image.key)); cursor = page.cursor;
  } while (cursor);
  expect(seen).toEqual(expected);
});

it('records new KV uploads, keeps the newest on page one and preserves pagination after deletions', async () => {
  const { env } = storage('KV');
  const first = await listGalleryPage(env, 24);
  const newKey = key(999);
  await putImage(env, newKey, new Uint8Array([1, 2, 3]), 'png');
  expect((await listGalleryPage(env, 24)).images[0]).toMatchObject({ key: newKey, size: 3 });
  await deleteImage(env, first.images[0].key);
  const next = await listGalleryPage(env, 24, first.cursor!);
  expect(next.images.some((image) => first.images.some((old) => old.key === image.key))).toBe(false);
  expect(next.images.some((image) => image.key === newKey)).toBe(false);
  await expect(listGalleryPage(env, 24, 'invalid')).rejects.toThrow('分页');
});

it('resumes bounded legacy discovery and never revives deleted objects', async () => {
  const { env, objects } = storage('KV', 205);
  const deletedKey = key(202);
  await deleteImage(env, deletedKey);
  objects.set(deletedKey, new Date()); // A stale KV list can briefly include a deleted key.
  const partial = await listGalleryPage(env, 24);
  expect(partial.indexing).toBe(true);
  expect(partial.images).toEqual([]);
  const outcomes = await Promise.all([listGalleryPage(env, 24), listGalleryPage(env, 24)]);
  expect(outcomes.every((page) => !page.indexing)).toBe(true);
  const all: string[] = [];
  let cursor: string | null = null;
  do {
    const page = await listGalleryPage(env, 24, cursor ?? undefined);
    all.push(...page.images.map((image) => image.key)); cursor = page.cursor;
  } while (cursor);
  expect(all).toHaveLength(204);
  expect(all).not.toContain(deletedKey);
  expect(new Set(all).size).toBe(204);
});

it('removes newly uploaded bytes if their catalog entry cannot be committed', async () => {
  const { env, objects } = storage('KV', 0);
  await env.DB!.prepare('DROP TABLE image_catalog').run();
  await expect(putImage(env, key(999), new Uint8Array([1]), 'png')).rejects.toThrow();
  expect(objects.has(key(999))).toBe(false);
});
