import type { D1DatabaseLike } from './db';

export type LinkCategory = 'mine' | 'favorite' | 'resource';
export type LinkType = 'website' | 'tool' | 'article' | 'resource' | 'project';
export type LinkStatus = 'active' | 'broken' | 'archived';

export const LINK_CATEGORIES: readonly LinkCategory[] = ['mine', 'favorite', 'resource'];
export const LINK_TYPES: readonly LinkType[] = ['website', 'tool', 'article', 'resource', 'project'];
export const LINK_STATUSES: readonly LinkStatus[] = ['active', 'broken', 'archived'];

export interface LinkRecord {
  id: string;
  title: string;
  url: string;
  description: string;
  category: LinkCategory;
  iconUrl: string | null;
  linkType: LinkType;
  tags: string[];
  featured: boolean;
  sortOrder: number;
  visible: boolean;
  status: LinkStatus;
  lastCheckedAt: string | null;
  lastCheckStatus: number | null;
  createdAt: string;
  updatedAt: string;
}

interface LinkRow extends Omit<LinkRecord, 'tags' | 'featured' | 'visible'> {
  tags: string | null;
  featured: number;
  visible: number;
}

const LINK_COLUMNS = `id, title, url, description, category,
  icon_url AS iconUrl, link_type AS linkType, tags, featured,
  sort_order AS sortOrder, visible, status,
  last_checked_at AS lastCheckedAt, last_check_status AS lastCheckStatus,
  created_at AS createdAt, updated_at AS updatedAt`;

function storedTags(value: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === 'string') : [];
  } catch { return []; }
}

function mapLink(row: LinkRow): LinkRecord {
  return { ...row, tags: storedTags(row.tags), featured: Boolean(row.featured), visible: Boolean(row.visible) };
}

export async function getLinkById(db: D1DatabaseLike, id: string): Promise<LinkRecord | null> {
  const row = await db.prepare(`SELECT ${LINK_COLUMNS} FROM links WHERE id = ? LIMIT 1`).bind(id).first<LinkRow>();
  return row ? mapLink(row) : null;
}

export async function getAllLinks(db: D1DatabaseLike | null | undefined, publicOnly = false): Promise<LinkRecord[]> {
  if (!db) return [];
  const { results } = await db.prepare(
    `SELECT ${LINK_COLUMNS} FROM links ${publicOnly ? "WHERE visible = 1 AND status <> 'archived'" : ''}
     ORDER BY featured DESC, sort_order ASC, created_at DESC`,
  ).all<LinkRow>();
  return (results ?? []).map(mapLink);
}

export const LINK_TITLE_MAX = 100;
export const LINK_URL_MAX = 2048;
export const LINK_DESCRIPTION_MAX = 500;

export interface LinkInput {
  title: string;
  url: string;
  description: string;
  category: LinkCategory;
  iconUrl: string | null;
  linkType: LinkType;
  tags: string[];
  featured: boolean;
  sortOrder: number;
  visible: boolean;
  status: LinkStatus;
}

export type ParsedLinkInput = { ok: true; value: LinkInput } | { ok: false; error: string };

/** 后台表单输入校验：标题必填、仅 http/https、简介限长。 */
export function parseLinkInput(body: Record<string, unknown>): ParsedLinkInput {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > LINK_TITLE_MAX) return { ok: false, error: `标题必填，且不超过 ${LINK_TITLE_MAX} 字。` };

  const url = typeof body.url === 'string' ? body.url.trim() : '';
  if (!url || url.length > LINK_URL_MAX) return { ok: false, error: `链接必填，且不超过 ${LINK_URL_MAX} 个字符。` };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: '链接格式无效。' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅支持 http/https 链接。' };
  }

  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (description.length > LINK_DESCRIPTION_MAX) return { ok: false, error: `简介不能超过 ${LINK_DESCRIPTION_MAX} 字。` };

  const category = body.category;
  if (category !== 'mine' && category !== 'favorite' && category !== 'resource') {
    return { ok: false, error: '分类无效。' };
  }

  if (body.iconUrl != null && typeof body.iconUrl !== 'string') return { ok: false, error: '图标地址格式无效。' };
  const iconUrl = typeof body.iconUrl === 'string' ? body.iconUrl.trim() : '';
  if (iconUrl) {
    try {
      const icon = new URL(iconUrl, 'https://local.invalid');
      if (iconUrl.length > LINK_URL_MAX || !['http:', 'https:'].includes(icon.protocol)
        || !/^(?:https?:\/\/|\/(?![\\/]))/i.test(iconUrl) || iconUrl.includes('\\')) throw new Error('icon');
    } catch { return { ok: false, error: '图标地址必须是 HTTP、HTTPS 或站内路径。' }; }
  }
  const linkType = body.linkType ?? 'website';
  if (!LINK_TYPES.includes(linkType as LinkType)) return { ok: false, error: '网址类型无效。' };
  const status = body.status ?? 'active';
  if (!LINK_STATUSES.includes(status as LinkStatus)) return { ok: false, error: '网址状态无效。' };
  const tagsInput = body.tags ?? [];
  if (!Array.isArray(tagsInput) || tagsInput.some((tag) => typeof tag !== 'string' || tag.trim().length > 40)) {
    return { ok: false, error: '标签格式无效，每项不能超过 40 个字符。' };
  }
  const tags = [...new Set((tagsInput as string[]).map((tag) => tag.trim()).filter(Boolean))];
  if (tags.length > 8) return { ok: false, error: '标签不能超过 8 项。' };
  const sortOrder = body.sortOrder === undefined || body.sortOrder === '' ? 99 : Number(body.sortOrder);
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100_000) return { ok: false, error: '排序值无效。' };
  if (body.featured !== undefined && typeof body.featured !== 'boolean') return { ok: false, error: '精选状态格式无效。' };
  if (body.visible !== undefined && typeof body.visible !== 'boolean') return { ok: false, error: '显示状态格式无效。' };

  return { ok: true, value: {
    title, url, description, category, iconUrl: iconUrl || null,
    linkType: linkType as LinkType, tags, featured: body.featured === true,
    sortOrder, visible: body.visible !== false, status: status as LinkStatus,
  } };
}
