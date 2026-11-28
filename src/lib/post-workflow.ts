import type { D1DatabaseLike } from './db';
import { randomToken, sha256 } from './auth/crypto';

/** Each author has one revocable, 24-hour preview link per article. */
export async function createPostPreview(db: D1DatabaseLike, postId: string, userId: string, now = new Date()) {
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const inserted = await db.prepare(`INSERT INTO post_preview_tokens (token_hash, post_id, created_by, expires_at)
    SELECT ?, p.id, u.id, ? FROM posts p JOIN users u ON u.id = ?
    WHERE p.id = ? AND p.deleted_at IS NULL AND u.active = 1
      AND (u.role = 'owner' OR (u.role = 'editor' AND p.author_id = u.id AND p.status <> 'archived'))
    ON CONFLICT(post_id, created_by) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at`)
    .bind(await sha256(token), expiresAt, userId, postId).run();
  return Number(inserted.meta.changes ?? 0) === 1 ? { token, expiresAt } : null;
}

export async function resolvePostPreview(db: D1DatabaseLike, token: string, now = new Date()): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = await db.prepare(`SELECT p.id FROM post_preview_tokens t
    JOIN posts p ON p.id = t.post_id JOIN users u ON u.id = t.created_by
    WHERE t.token_hash = ? AND t.expires_at > ? AND p.deleted_at IS NULL AND u.active = 1
      AND (u.role = 'owner' OR (u.role = 'editor' AND p.author_id = u.id AND p.status <> 'archived')) LIMIT 1`)
    .bind(await sha256(token), now.toISOString()).first<{ id: string }>();
  return row?.id ?? null;
}

export async function publishScheduledPosts(db: D1DatabaseLike, now = new Date()): Promise<number> {
  const time = now.toISOString();
  // Bounded indexed update; the author check happens in the write, not a prior read.
  const result = await db.prepare(`UPDATE posts SET status = 'published', publish_at = NULL,
    version = version + 1, updated_at = ?, updated_date = ?
    WHERE id IN (SELECT p.id FROM posts p JOIN users u ON u.id = p.author_id
      WHERE p.status = 'draft' AND p.deleted_at IS NULL AND p.publish_at IS NOT NULL AND p.publish_at <= ?
        AND u.active = 1 AND u.role IN ('owner', 'editor') ORDER BY p.publish_at LIMIT 10) RETURNING id`)
    .bind(time, time, time).all<{ id: string }>();
  return result.results.length;
}
