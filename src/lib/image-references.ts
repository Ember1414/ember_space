import type { D1DatabaseLike } from './db';

/** Include unpublished content so a later restore or publication cannot lose its images. */
export async function isImageReferenced(db: D1DatabaseLike, key: string): Promise<boolean> {
  const path = `/images/${key}`;
  // D1 limits compound SELECT terms; separate EXISTS clauses avoid that limit.
  const row = await db.prepare(`SELECT (
    EXISTS (SELECT 1 FROM posts WHERE instr(body, ?) > 0 OR instr(coalesce(cover, ''), ?) > 0)
    OR EXISTS (SELECT 1 FROM projects WHERE instr(body, ?) > 0 OR instr(coalesce(cover, ''), ?) > 0)
    OR EXISTS (SELECT 1 FROM users WHERE instr(coalesce(avatar_url, ''), ?) > 0)
    OR EXISTS (SELECT 1 FROM site_content WHERE instr(value, ?) > 0)
    OR EXISTS (SELECT 1 FROM post_revisions WHERE instr(snapshot, ?) > 0)
    OR EXISTS (SELECT 1 FROM links WHERE instr(coalesce(icon_url, ''), ?) > 0)
  ) AS referenced`).bind(path, path, path, path, path, path, path, path).first<{ referenced: number }>();
  return Boolean(row?.referenced);
}

/** One bounded request for a gallery page; no private content leaves D1. */
export async function referencedImageKeys(db: D1DatabaseLike, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const result = await db.prepare(`WITH candidates AS (SELECT value AS key, '/images/' || value AS path FROM json_each(?))
    SELECT key FROM candidates c WHERE
      EXISTS (SELECT 1 FROM posts WHERE instr(body, c.path) > 0 OR instr(coalesce(cover, ''), c.path) > 0)
      OR EXISTS (SELECT 1 FROM post_revisions WHERE instr(snapshot, c.path) > 0)
      OR EXISTS (SELECT 1 FROM projects WHERE instr(body, c.path) > 0 OR instr(coalesce(cover, ''), c.path) > 0)
      OR EXISTS (SELECT 1 FROM users WHERE instr(coalesce(avatar_url, ''), c.path) > 0)
      OR EXISTS (SELECT 1 FROM site_content WHERE instr(value, c.path) > 0)
      OR EXISTS (SELECT 1 FROM links WHERE instr(coalesce(icon_url, ''), c.path) > 0)
    `).bind(JSON.stringify(keys.slice(0, 24))).all<{ key: string }>();
  return new Set(result.results.map((row) => row.key));
}
