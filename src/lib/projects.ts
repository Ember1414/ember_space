import type { D1DatabaseLike } from './db';
import type { CollectionEntry } from 'astro:content';
import { repositoryUrlKey } from './repoUrl';

export type ProjectLang = 'zh' | 'en';

export interface ProjectRecord {
  id: string;
  slug: string;
  lang: ProjectLang;
  name: string;
  summary: string;
  body: string;
  cover: string | null;
  coverAlt: string | null;
  repoUrl: string | null;
  demoUrl: string | null;
  docsUrl: string | null;
  projectType: string;
  status: string;
  role: string;
  year: number;
  tags: string[];
  highlights: string[];
  featured: boolean;
  sortOrder: number;
  visible: boolean;
  ownerId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectInput {
  slug: string;
  lang: ProjectLang;
  name: string;
  summary: string;
  body: string;
  cover: string | null;
  coverAlt: string | null;
  repoUrl: string | null;
  demoUrl: string | null;
  docsUrl: string | null;
  projectType: string;
  status: string;
  role: string;
  year: number;
  tags: string[];
  highlights: string[];
  featured: boolean;
  sortOrder: number;
  visible: boolean;
}

/** 将旧的 Markdown 项目转换为 D1 项目视图，供本地回退和迁移期间复用。 */
export function projectFromCollection(entry: CollectionEntry<'projects'>): ProjectRecord {
  const data = entry.data;
  const image = data.image as { src?: string } | undefined;
  return {
    id: entry.id,
    slug: entry.id,
    lang: data.lang,
    name: data.name,
    summary: data.description,
    body: '',
    cover: image?.src ?? null,
    coverAlt: data.imageAlt ?? null,
    repoUrl: data.repo ?? null,
    demoUrl: data.url ?? null,
    docsUrl: null,
    projectType: data.tags[0] ?? '',
    status: data.status ?? '',
    role: data.role ?? '',
    year: data.year,
    tags: [...data.tags],
    highlights: [...data.highlights],
    featured: data.featured,
    sortOrder: data.order,
    visible: true,
    ownerId: null,
    version: 1,
    createdAt: '',
    updatedAt: '',
  };
}

export type ProjectInputResult =
  | { ok: true; value: ProjectInput }
  | { ok: false; error: string };

export type ExpectedProjectVersionResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

interface ProjectRow extends Omit<ProjectRecord, 'tags' | 'highlights' | 'featured' | 'visible'> {
  tags: string | null;
  highlights: string | null;
  featured: number;
  visible: number;
}

const PROJECT_COLUMNS = `
  id, slug, lang, name, summary, body, cover, cover_alt AS coverAlt,
  repo_url AS repoUrl, demo_url AS demoUrl, docs_url AS docsUrl,
  project_type AS projectType, status, role, year, tags, highlights,
  featured, sort_order AS sortOrder, visible, owner_id AS ownerId,
  version, created_at AS createdAt, updated_at AS updatedAt`;

const MAX_TAGS = 12;
const MAX_HIGHLIGHTS = 8;

function parseStringArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapProject(row: ProjectRow): ProjectRecord {
  return {
    ...row,
    tags: parseStringArray(row.tags),
    highlights: parseStringArray(row.highlights),
    featured: Boolean(row.featured),
    visible: Boolean(row.visible),
    year: Number(row.year),
    version: Number(row.version),
    cover: row.cover ? String(row.cover) : null,
    coverAlt: row.coverAlt ? String(row.coverAlt) : null,
    repoUrl: row.repoUrl ? String(row.repoUrl) : null,
    demoUrl: row.demoUrl ? String(row.demoUrl) : null,
    docsUrl: row.docsUrl ? String(row.docsUrl) : null,
    ownerId: row.ownerId ? String(row.ownerId) : null,
  };
}

function normalizedText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKC').trim();
  return normalized.length <= max ? normalized : null;
}

function optionalUrl(value: unknown, max: number, label: string): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const text = normalizedText(value, max);
  if (text === null) return { ok: false, error: `${label}格式无效或超过 ${max} 个字符。` };
  if (text.startsWith('/') && !text.startsWith('//') && !text.includes('\\')) return { ok: true, value: text };
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
  } catch {
    return { ok: false, error: `${label}必须是 HTTP 或 HTTPS 地址。` };
  }
  return { ok: true, value: text };
}

function stringArray(value: unknown, label: string, maxItems: number, maxItemLength: number): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: `${label}格式无效。` };
  const result: string[] = [];
  for (const item of value) {
    const text = normalizedText(item, maxItemLength);
    if (text === null) return { ok: false, error: `${label}中的每一项不能超过 ${maxItemLength} 个字符。` };
    if (text && !result.includes(text)) result.push(text);
  }
  if (result.length > maxItems) return { ok: false, error: `${label}不能超过 ${maxItems} 项。` };
  return { ok: true, value: result };
}

export function createProjectSlug(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '') || `project-${crypto.randomUUID().slice(0, 12)}`;
}

export function parseExpectedProjectVersion(value: unknown): ExpectedProjectVersionResult {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value < Number.MAX_SAFE_INTEGER
    ? { ok: true, value }
    : { ok: false, error: '项目版本号无效，请刷新后重试。' };
}

export function parseProjectInput(input: Record<string, unknown>): ProjectInputResult {
  const name = normalizedText(input.name, 120);
  const summary = normalizedText(input.summary, 500);
  const body = normalizedText(input.body, 40_000);
  if (!name) return { ok: false, error: '项目名称不能为空，且不能超过 120 个字符。' };
  if (summary === null) return { ok: false, error: '项目简介格式无效或超过 500 个字符。' };
  if (!body) return { ok: false, error: '项目详情不能为空。' };

  const requestedSlug = input.slug === undefined || input.slug === null || input.slug === ''
    ? createProjectSlug(name)
    : normalizedText(input.slug, 100);
  if (!requestedSlug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(requestedSlug)) {
    return { ok: false, error: '项目标识只能包含小写字母、数字和短横线。' };
  }

  const lang = input.lang ?? 'zh';
  if (lang !== 'zh' && lang !== 'en') return { ok: false, error: '项目语言必须是 zh 或 en。' };

  const cover = optionalUrl(input.cover, 2048, '封面地址');
  if (!cover.ok) return cover;
  const coverAlt = normalizedText(input.coverAlt ?? '', 300);
  if (coverAlt === null) return { ok: false, error: '封面替代文本不能超过 300 个字符。' };
  if (cover.value && !coverAlt) return { ok: false, error: '设置封面时必须填写替代文本。' };

  const repoUrl = optionalUrl(input.repoUrl, 2048, '仓库地址');
  if (!repoUrl.ok) return repoUrl;
  const demoUrl = optionalUrl(input.demoUrl, 2048, '演示地址');
  if (!demoUrl.ok) return demoUrl;
  const docsUrl = optionalUrl(input.docsUrl, 2048, '文档地址');
  if (!docsUrl.ok) return docsUrl;

  const projectType = normalizedText(input.projectType ?? '', 60);
  const status = normalizedText(input.status ?? '', 60);
  const role = normalizedText(input.role ?? '', 120);
  if (projectType === null || status === null || role === null) {
    return { ok: false, error: '项目类型、状态或角色格式无效。' };
  }

  const year = Number(input.year);
  if (!Number.isSafeInteger(year) || year < 1970 || year > 2200) return { ok: false, error: '项目年份无效。' };

  const tags = stringArray(input.tags ?? [], '标签', MAX_TAGS, 40);
  if (!tags.ok) return tags;
  const highlights = stringArray(input.highlights ?? [], '项目亮点', MAX_HIGHLIGHTS, 300);
  if (!highlights.ok) return highlights;

  const sortOrder = input.sortOrder === undefined || input.sortOrder === '' ? 99 : Number(input.sortOrder);
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100_000) return { ok: false, error: '排序值无效。' };
  if (input.featured !== undefined && typeof input.featured !== 'boolean') return { ok: false, error: '精选状态格式无效。' };
  if (input.visible !== undefined && typeof input.visible !== 'boolean') return { ok: false, error: '显示状态格式无效。' };

  return {
    ok: true,
    value: {
      slug: requestedSlug,
      lang,
      name,
      summary: summary ?? '',
      body,
      cover: cover.value,
      coverAlt: coverAlt || null,
      repoUrl: repoUrl.value,
      demoUrl: demoUrl.value,
      docsUrl: docsUrl.value,
      projectType: projectType ?? '',
      status: status ?? '',
      role: role ?? '',
      year,
      tags: tags.value,
      highlights: highlights.value,
      featured: input.featured === true,
      sortOrder,
      visible: input.visible !== false,
    },
  };
}

export async function getAllProjects(db: D1DatabaseLike, lang?: ProjectLang, includeHidden = false): Promise<ProjectRecord[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (lang) {
    conditions.push('lang = ?');
    values.push(lang);
  }
  if (!includeHidden) conditions.push('visible = 1');
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await db.prepare(
    `SELECT ${PROJECT_COLUMNS} FROM projects ${where}
     ORDER BY featured DESC, sort_order ASC, year DESC, updated_at DESC`,
  ).bind(...values).all<ProjectRow>();
  return result.results.map(mapProject);
}

export async function getProjectById(db: D1DatabaseLike, id: string): Promise<ProjectRecord | null> {
  const row = await db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ? LIMIT 1`)
    .bind(id).first<ProjectRow>();
  return row ? mapProject(row) : null;
}

export class ProjectRepositoryConflict extends Error {
  constructor(public readonly projectId: string) {
    super('这个仓库在当前语言已有展示项目，请打开已有项目编辑。');
  }
}

async function projectWriteError(db: D1DatabaseLike, error: unknown, input: ProjectInput, exceptId?: string): Promise<never> {
  if (error instanceof Error && /UNIQUE constraint/i.test(error.message)) {
    const key = repositoryUrlKey(input.repoUrl);
    if (key) {
      const existing = await db.prepare('SELECT id FROM projects WHERE repo_key = ? AND lang = ? LIMIT 1')
        .bind(key, input.lang).first<{ id: string }>();
      if (existing && existing.id !== exceptId) throw new ProjectRepositoryConflict(existing.id);
    }
  }
  throw error;
}

export async function getPublicProjectBySlug(db: D1DatabaseLike, slug: string, lang: ProjectLang): Promise<ProjectRecord | null> {
  const row = await db.prepare(
    `SELECT ${PROJECT_COLUMNS} FROM projects WHERE slug = ? AND lang = ? AND visible = 1 LIMIT 1`,
  ).bind(slug, lang).first<ProjectRow>();
  return row ? mapProject(row) : null;
}

export async function createProject(db: D1DatabaseLike, input: ProjectInput, ownerId: string, now: string): Promise<ProjectRecord> {
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO projects (
      id, slug, lang, name, summary, body, cover, cover_alt, repo_url, demo_url, docs_url,
      project_type, status, role, year, tags, highlights, featured, sort_order, visible,
      owner_id, version, created_at, updated_at, repo_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).bind(
    id, input.slug, input.lang, input.name, input.summary, input.body, input.cover, input.coverAlt,
    input.repoUrl, input.demoUrl, input.docsUrl, input.projectType, input.status, input.role, input.year,
    JSON.stringify(input.tags), JSON.stringify(input.highlights), input.featured ? 1 : 0, input.sortOrder,
    input.visible ? 1 : 0, ownerId, now, now, repositoryUrlKey(input.repoUrl),
  ).run().catch((error: unknown) => projectWriteError(db, error, input));
  const project = await getProjectById(db, id);
  if (!project) throw new Error('Created project could not be read.');
  return project;
}

export async function updateProject(
  db: D1DatabaseLike,
  id: string,
  input: ProjectInput,
  expectedVersion: number,
  now: string,
): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE projects SET
      slug = ?, lang = ?, name = ?, summary = ?, body = ?, cover = ?, cover_alt = ?,
      repo_url = ?, demo_url = ?, docs_url = ?, project_type = ?, status = ?, role = ?, year = ?,
      tags = ?, highlights = ?, featured = ?, sort_order = ?, visible = ?, updated_at = ?, repo_key = ?, version = version + 1
     WHERE id = ? AND version = ?`,
  ).bind(
    input.slug, input.lang, input.name, input.summary, input.body, input.cover, input.coverAlt,
    input.repoUrl, input.demoUrl, input.docsUrl, input.projectType, input.status, input.role, input.year,
    JSON.stringify(input.tags), JSON.stringify(input.highlights), input.featured ? 1 : 0, input.sortOrder,
    input.visible ? 1 : 0, now, repositoryUrlKey(input.repoUrl), id, expectedVersion,
  ).run().catch((error: unknown) => projectWriteError(db, error, input, id));
  return Number(result.meta.changes ?? 0) === 1;
}

export async function hideProject(db: D1DatabaseLike, id: string, expectedVersion: number, now: string): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE projects SET visible = 0, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?`,
  ).bind(now, id, expectedVersion).run();
  return Number(result.meta.changes ?? 0) === 1;
}
