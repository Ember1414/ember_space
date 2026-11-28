import type { D1DatabaseLike } from './db';

interface QueuedPost {
  postId: string; generation: string; version: number | null; title: string | null;
  description: string | null; body: string | null; tags: string | null; status: string | null; deletedAt: string | null;
}

/** Idempotent outbox: acknowledge only after the independent index commits. */
async function writeSearchQueue(db: D1DatabaseLike, searchDb: D1DatabaseLike): Promise<number> {
  const queued = await db.prepare(`SELECT q.post_id AS postId, q.generation, p.version, p.title, p.description, p.body, p.tags,
    p.status, p.deleted_at AS deletedAt FROM search_index_queue q LEFT JOIN posts p ON p.id = q.post_id
    ORDER BY q.enqueued_at, q.post_id LIMIT 10`).all<QueuedPost>();
  if (!queued.results.length) return 0;
  await searchDb.batch(queued.results.map((post) => post.status === 'published' && !post.deletedAt
    ? searchDb.prepare(`INSERT INTO search_documents (id, title, description, body, tags, source_version) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, body = excluded.body,
        tags = excluded.tags, source_version = excluded.source_version WHERE excluded.source_version >= search_documents.source_version`)
      .bind(post.postId, post.title, post.description, post.body, post.tags, post.version)
    : searchDb.prepare('DELETE FROM search_documents WHERE id = ? AND source_version <= ?').bind(post.postId, post.version ?? Number.MAX_SAFE_INTEGER)));
  await db.batch(queued.results.map((post) => db.prepare('DELETE FROM search_index_queue WHERE post_id = ? AND generation = ?')
    .bind(post.postId, post.generation)));
  return queued.results.length;
}

export async function queueSearchRebuild(db: D1DatabaseLike): Promise<void> {
  await db.prepare(`INSERT INTO search_index_queue (post_id, enqueued_at) SELECT id, updated_at FROM posts WHERE 1
    ON CONFLICT(post_id) DO UPDATE SET generation = hex(randomblob(16)), enqueued_at = excluded.enqueued_at`).run();
}

export class SearchIndexBusyError extends Error {}

async function withIndexLease<T>(db: D1DatabaseLike, task: () => Promise<T>): Promise<T> {
  const token = crypto.randomUUID();
  const now = new Date();
  const acquired = await db.prepare(`INSERT INTO maintenance_jobs (name, locked_until, lock_token) VALUES ('search-index', ?, ?)
    ON CONFLICT(name) DO UPDATE SET locked_until = excluded.locked_until, lock_token = excluded.lock_token
    WHERE maintenance_jobs.locked_until IS NULL OR maintenance_jobs.locked_until <= ? RETURNING name`)
    .bind(new Date(now.getTime() + 120000).toISOString(), token, now.toISOString()).first();
  if (!acquired) throw new SearchIndexBusyError('索引正在同步，请稍后重试。');
  try {
    return await task();
  } finally {
    await db.prepare("UPDATE maintenance_jobs SET locked_until = NULL, lock_token = NULL WHERE name = 'search-index' AND lock_token = ?").bind(token).run();
  }
}

export async function syncSearchIndex(db: D1DatabaseLike, searchDb: D1DatabaseLike): Promise<number> {
  try { return await withIndexLease(db, () => writeSearchQueue(db, searchDb)); }
  catch (error) { if (error instanceof SearchIndexBusyError) return 0; throw error; }
}

/** A restored backup may have lower versions than the disposable index. */
export async function rebuildSearchIndex(db: D1DatabaseLike, searchDb: D1DatabaseLike) {
  await withIndexLease(db, async () => {
    await queueSearchRebuild(db);
    await searchDb.prepare('DELETE FROM search_documents').run();
  });
}

/** Parameterized phrase syntax prevents FTS operators from changing the query. */
export async function searchCandidateIds(searchDb: D1DatabaseLike, query: string): Promise<string[]> {
  const rows = await searchDb.prepare(`SELECT d.id FROM posts_fts JOIN search_documents d ON d.rowid = posts_fts.rowid
    WHERE posts_fts MATCH ? ORDER BY rank LIMIT 200`).bind(`"${query.replaceAll('"', '""')}"`).all<{ id: string }>();
  if (!rows.results.length && !await searchDb.prepare('SELECT 1 AS present FROM search_documents LIMIT 1').first()) {
    throw new Error('Search index has not been initialized');
  }
  return rows.results.map((row) => row.id);
}
