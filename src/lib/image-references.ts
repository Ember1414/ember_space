import type { D1DatabaseLike } from './db';

/** Include unpublished content so a later restore or publication cannot lose its images. */
export async function isImageReferenced(db: D1DatabaseLike, key: string): Promise<boolean> {
  const path = `/images/${key}`;
  const row = await db.prepare(`SELECT 1 AS referenced FROM (
    SELECT id FROM posts WHERE instr(body, ?) > 0 OR instr(coalesce(cover, ''), ?) > 0
    UNION ALL SELECT id FROM projects WHERE instr(body, ?) > 0 OR instr(coalesce(cover, ''), ?) > 0
    UNION ALL SELECT id FROM users WHERE instr(coalesce(avatar_url, ''), ?) > 0
    UNION ALL SELECT key FROM site_content WHERE instr(value, ?) > 0
  ) LIMIT 1`).bind(path, path, path, path, path, path).first<{ referenced: number }>();
  return Boolean(row);
}
