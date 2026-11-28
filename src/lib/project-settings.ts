import type { D1DatabaseLike } from './db';
import { t, type Lang } from '../i18n/ui';

export interface ProjectPageSettings { title: string; intro: string; }

export function parseProjectPageSettings(input: Record<string, unknown>): ProjectPageSettings | null {
  if (typeof input.title !== 'string' || typeof input.intro !== 'string') return null;
  const title = input.title.trim();
  const intro = input.intro.trim();
  return title.length <= 100 && intro.length <= 1000 ? { title, intro } : null;
}

export async function getProjectPageSettings(db: D1DatabaseLike | undefined, lang: Lang): Promise<ProjectPageSettings> {
  const defaults = { title: t(lang, 'projects.title'), intro: t(lang, 'projects.subtitle') };
  if (!db) return defaults;
  const row = await db.prepare('SELECT value FROM site_content WHERE key = ? LIMIT 1')
    .bind(`projects:${lang}`).first<{ value: string }>();
  if (!row) return defaults;
  try {
    const stored = parseProjectPageSettings(JSON.parse(row.value));
    return { title: stored?.title || defaults.title, intro: stored?.intro || defaults.intro };
  } catch { return defaults; }
}
