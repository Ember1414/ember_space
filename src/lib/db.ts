import { env as cloudflareEnv } from 'cloudflare:workers';
import { renderMarkdownDocument, type MarkdownHeading } from './posts/render';

export interface D1ResultLike<T = unknown> {
  results: T[];
  success: boolean;
  meta: { changes?: number; [key: string]: unknown };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  run<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<D1ResultLike[]>;
}

export interface R2ObjectBodyLike {
  body: ReadableStream;
  httpMetadata?: { contentType?: string };
  etag?: string;
}

export interface R2BucketLike {
  put(
    key: string,
    value: Uint8Array | ArrayBuffer | ReadableStream,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBodyLike | null>;
  delete(key: string): Promise<void>;
  list(options?: { limit?: number; cursor?: string }): Promise<{
    objects: Array<{ key: string; uploaded?: string | Date; size?: number }>;
    truncated?: boolean;
    cursor?: string;
  }>;
}

/** KV 是 R2 未开通（免绑卡）时的图片存储回退方案。 */
export interface KVNamespaceLike {
  get(key: string, type: 'arrayBuffer'): Promise<ArrayBuffer | null>;
  put(key: string, value: ArrayBuffer | Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { limit?: number; cursor?: string }): Promise<{ keys: Array<{ name: string }>; list_complete: boolean; cursor?: string }>;
}

export type Role = 'owner' | 'editor' | 'reader';
export type PostStatus = 'draft' | 'published' | 'archived';

export interface RuntimeEnv {
  DB?: D1DatabaseLike;
  SEARCH_DB?: D1DatabaseLike;
  IMAGES?: R2BucketLike;
  IMAGES_KV?: KVNamespaceLike;
  ENVIRONMENT?: string;
  CF_PAGES?: string;
  INITIAL_SETUP_KEY?: string;
  SESSION_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_SYNC_SECRET?: string;
}

export interface PostSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  bodyLength: number;
  pubDate: string;
  updatedDate: string | null;
  tags: string[];
  lang: 'zh' | 'en';
  cover: string | null;
  coverAlt: string | null;
  featured: boolean;
  series: string | null;
  translationKey: string | null;
  status: PostStatus;
  authorId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PostRecord extends PostSummary {
  body: string;
  bodyHtml: string;
  headings: MarkdownHeading[];
}

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  active: boolean;
}

type PostSummaryRow = Omit<PostSummary, 'tags' | 'featured'> & {
  tags: string | null;
  featured: number;
};

type PostRow = PostSummaryRow & { body: string };

const asDate = (value: unknown) => (value ? String(value) : new Date().toISOString());

function mapPostSummary(row: PostSummaryRow): PostSummary {
  return {
    ...row,
    tags: row.tags ? JSON.parse(row.tags) : [],
    featured: Boolean(row.featured),
    bodyLength: Number(row.bodyLength ?? 0),
    pubDate: asDate(row.pubDate),
    updatedDate: row.updatedDate ? String(row.updatedDate) : null,
    cover: row.cover ? String(row.cover) : null,
    coverAlt: row.coverAlt ? String(row.coverAlt) : null,
    translationKey: row.translationKey ? String(row.translationKey) : null,
    series: row.series ? String(row.series) : null,
    status: (row.status ?? 'draft') as PostStatus,
    authorId: row.authorId ? String(row.authorId) : null,
    createdAt: asDate(row.createdAt),
    updatedAt: asDate(row.updatedAt),
  };
}

function mapPost(row: PostRow): PostRecord {
  const document = renderMarkdownDocument(row.body);
  return {
    ...mapPostSummary(row),
    body: row.body,
    bodyHtml: document.html,
    headings: document.headings,
  };
}

const POST_SUMMARY_COLUMNS = `id, slug, title, description, length(body) AS bodyLength,
  pub_date AS pubDate, updated_date AS updatedDate, tags, lang, cover, cover_alt AS coverAlt,
  featured, series, translation_key AS translationKey, status, author_id AS authorId,
  created_at AS createdAt, updated_at AS updatedAt`;

const POST_COLUMNS = `id, slug, title, description, body, length(body) AS bodyLength,
  pub_date AS pubDate, updated_date AS updatedDate, tags, lang, cover, cover_alt AS coverAlt,
  featured, series, translation_key AS translationKey, status, author_id AS authorId,
  created_at AS createdAt, updated_at AS updatedAt`;

/** Astro's Cloudflare v14 adapter exposes bindings through cloudflare:workers. */
export function runtimeEnv(_locals?: unknown): RuntimeEnv {
  // IMAGES（R2）与 IMAGES_KV（KV）按需绑定：wrangler.toml 未启用时 Cloudflare.Env 上不存在，
  // 运行时读取 undefined 走降级路径，因此这里做一次宽容转换。
  const configuredEnv = cloudflareEnv as unknown as RuntimeEnv;
  return {
    DB: configuredEnv.DB,
    SEARCH_DB: configuredEnv.SEARCH_DB,
    IMAGES: configuredEnv.IMAGES,
    IMAGES_KV: configuredEnv.IMAGES_KV,
    ENVIRONMENT: configuredEnv.ENVIRONMENT,
    CF_PAGES: configuredEnv.CF_PAGES,
    INITIAL_SETUP_KEY: configuredEnv.INITIAL_SETUP_KEY,
    SESSION_SECRET: configuredEnv.SESSION_SECRET,
    GITHUB_CLIENT_ID: configuredEnv.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: configuredEnv.GITHUB_CLIENT_SECRET,
    GITHUB_SYNC_SECRET: configuredEnv.GITHUB_SYNC_SECRET,
  };
}

/** Source Markdown is only a development fallback outside a Pages production runtime. */
export function allowsStaticPostFallback(env: RuntimeEnv | null | undefined): boolean {
  return !env?.DB && env?.ENVIRONMENT !== 'production' && env?.CF_PAGES !== '1';
}

export async function getPublishedPostSummaries(
  env: RuntimeEnv | null | undefined,
  lang?: 'zh' | 'en',
  limit?: number,
): Promise<PostSummary[] | null> {
  if (!env?.DB) return null;
  const where = lang ? 'WHERE deleted_at IS NULL AND status = ? AND lang = ?' : 'WHERE deleted_at IS NULL AND status = ?';
  const params = lang ? ['published', lang] : ['published'];
  const result = await env.DB.prepare(
    `SELECT ${POST_SUMMARY_COLUMNS} FROM posts ${where} ORDER BY pub_date DESC, created_at DESC${limit ? ' LIMIT ?' : ''}`,
  )
    .bind(...params, ...(limit ? [Math.min(1000, Math.max(1, Math.floor(limit)))] : []))
    .all<PostSummaryRow>();
  return result.results.map(mapPostSummary);
}

export const POST_PAGE_SIZE = 12;
export function postPageNumber(value: string | null): number {
  const page = Number(value || 1);
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, 100000) : 1;
}

export interface PostPageResult { posts: PostSummary[]; total: number; page: number; pages: number; }
export async function getPublishedPostPage(env: RuntimeEnv, lang: 'zh' | 'en', requestedPage = 1, tag?: string): Promise<PostPageResult> {
  if (!env.DB) throw new Error('Database unavailable');
  const where = `status = 'published' AND deleted_at IS NULL AND lang = ?${tag !== undefined
    ? ' AND id IN (SELECT post_id FROM post_tags WHERE tag = ?)' : ''}`;
  const parameters = [lang, ...(tag !== undefined ? [tag] : [])];
  const count = await env.DB.prepare(`SELECT count(*) AS total FROM posts WHERE ${where}`).bind(...parameters).first<{ total: number }>();
  const total = Number(count?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / POST_PAGE_SIZE));
  const page = Math.min(postPageNumber(String(requestedPage)), pages);
  const rows = await env.DB.prepare(`SELECT ${POST_SUMMARY_COLUMNS} FROM posts WHERE ${where}
    ORDER BY pub_date DESC, created_at DESC, id LIMIT ? OFFSET ?`).bind(...parameters, POST_PAGE_SIZE, (page - 1) * POST_PAGE_SIZE).all<PostSummaryRow>();
  return { posts: rows.results.map(mapPostSummary), total, page, pages };
}

export async function getPostOverview(env: RuntimeEnv, lang: 'zh' | 'en') {
  if (!env.DB) throw new Error('Database unavailable');
  const [count, topics, featured, tagCount] = await Promise.all([
    env.DB.prepare("SELECT count(*) AS total FROM posts WHERE status = 'published' AND deleted_at IS NULL AND lang = ?")
      .bind(lang).first<{ total: number }>(),
    env.DB.prepare(`SELECT j.tag, count(*) AS count FROM posts p JOIN post_tags j ON j.post_id = p.id
      WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.lang = ? GROUP BY j.tag ORDER BY count DESC, tag LIMIT 12`)
      .bind(lang).all<{ tag: string; count: number }>(),
    env.DB.prepare(`SELECT ${POST_SUMMARY_COLUMNS} FROM posts
      WHERE status = 'published' AND deleted_at IS NULL AND lang = ? AND featured = 1 ORDER BY pub_date DESC, created_at DESC LIMIT 2`)
      .bind(lang).all<PostSummaryRow>(),
    env.DB.prepare(`SELECT count(DISTINCT j.tag) AS total FROM posts p JOIN post_tags j ON j.post_id = p.id
      WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.lang = ?`).bind(lang).first<{ total: number }>(),
  ]);
  return { total: Number(count?.total ?? 0), tagCount: Number(tagCount?.total ?? 0), topics: topics.results, featured: featured.results.map(mapPostSummary) };
}

export interface PostContext { older: PostSummary | null; newer: PostSummary | null; related: PostSummary[]; }
export async function getPostContext(env: RuntimeEnv, post: PostRecord): Promise<PostContext> {
  if (!env.DB) throw new Error('Database unavailable');
  const where = "status = 'published' AND deleted_at IS NULL AND lang = ?";
  const parameters = [post.lang, post.pubDate, post.createdAt, post.id];
  const [older, newer, related] = await Promise.all([
    env.DB.prepare(`SELECT ${POST_SUMMARY_COLUMNS} FROM posts WHERE ${where} AND (pub_date, created_at, id) < (?, ?, ?)
      ORDER BY pub_date DESC, created_at DESC, id DESC LIMIT 1`).bind(...parameters).first<PostSummaryRow>(),
    env.DB.prepare(`SELECT ${POST_SUMMARY_COLUMNS} FROM posts WHERE ${where} AND (pub_date, created_at, id) > (?, ?, ?)
      ORDER BY pub_date, created_at, id LIMIT 1`).bind(...parameters).first<PostSummaryRow>(),
    env.DB.prepare(`SELECT ${POST_SUMMARY_COLUMNS} FROM posts WHERE ${where} AND id <> ?
      AND id IN (SELECT post_id FROM post_tags WHERE tag IN (SELECT value FROM json_each(?)))
      ORDER BY (SELECT count(*) FROM post_tags WHERE post_id = posts.id AND tag IN (SELECT value FROM json_each(?))) DESC,
        pub_date DESC, created_at DESC LIMIT 3`).bind(post.lang, post.id, JSON.stringify(post.tags), JSON.stringify(post.tags)).all<PostSummaryRow>(),
  ]);
  return { older: older ? mapPostSummary(older) : null, newer: newer ? mapPostSummary(newer) : null, related: related.results.map(mapPostSummary) };
}

export async function getPublishedPostSummariesByTag(
  env: RuntimeEnv | null | undefined,
  lang: 'zh' | 'en',
  tag: string,
): Promise<PostSummary[] | null> {
  if (!env?.DB) return null;
  const result = await env.DB.prepare(
    `SELECT ${POST_SUMMARY_COLUMNS} FROM posts
      WHERE deleted_at IS NULL AND status = 'published' AND lang = ?
        AND id IN (SELECT post_id FROM post_tags WHERE tag = ?)
      ORDER BY pub_date DESC, created_at DESC`,
  ).bind(lang, tag).all<PostSummaryRow>();
  return result.results.map(mapPostSummary);
}

export async function getPublishedTranslationSlug(
  env: RuntimeEnv | null | undefined,
  translationKey: string,
  lang: 'zh' | 'en',
): Promise<string | null> {
  if (!env?.DB || !translationKey) return null;
  const row = await env.DB.prepare(
    `SELECT slug FROM posts
     WHERE deleted_at IS NULL AND status = 'published' AND translation_key = ? AND lang = ?
     ORDER BY pub_date DESC, created_at DESC LIMIT 1`,
  ).bind(translationKey, lang).first<{ slug: string }>();
  return row?.slug ?? null;
}

export async function hasPublishedPostWithTag(
  env: RuntimeEnv | null | undefined,
  lang: 'zh' | 'en',
  tag: string,
): Promise<boolean | null> {
  if (!env?.DB) return null;
  const row = await env.DB.prepare(
    `SELECT 1 AS found FROM posts
     WHERE deleted_at IS NULL AND status = 'published' AND lang = ?
       AND id IN (SELECT post_id FROM post_tags WHERE tag = ?)
     LIMIT 1`,
  ).bind(lang, tag).first<{ found: number }>();
  return Boolean(row?.found);
}

export async function getPostBySlug(env: RuntimeEnv | null | undefined, slug: string): Promise<PostRecord | null> {
  if (!env?.DB) return null;
  const row = await env.DB.prepare(
    `SELECT ${POST_COLUMNS} FROM posts WHERE deleted_at IS NULL AND slug = ? AND status = 'published' LIMIT 1`,
  )
    .bind(slug)
    .first<PostRow>();
  return row ? mapPost(row) : null;
}

export async function getPublishedPostBySlug(
  env: RuntimeEnv | null | undefined,
  slug: string,
  lang: 'zh' | 'en',
): Promise<PostRecord | null> {
  if (!env?.DB) return null;
  const row = await env.DB.prepare(
    `SELECT ${POST_COLUMNS} FROM posts WHERE deleted_at IS NULL AND slug = ? AND lang = ? AND status = 'published' LIMIT 1`,
  )
    .bind(slug, lang)
    .first<PostRow>();
  return row ? mapPost(row) : null;
}

export async function getPostById(env: RuntimeEnv | null | undefined, id: string): Promise<PostRecord | null> {
  if (!env?.DB) return null;
  const row = await env.DB.prepare(
    `SELECT ${POST_COLUMNS} FROM posts WHERE deleted_at IS NULL AND id = ? LIMIT 1`,
  )
    .bind(id)
    .first<PostRow>();
  return row ? mapPost(row) : null;
}

export async function countPosts(env: RuntimeEnv | null | undefined): Promise<{ total: number; published: number; drafts: number } | null> {
  if (!env?.DB) return null;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) as total,
      SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) as published,
      SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) as drafts FROM posts WHERE deleted_at IS NULL`,
  ).first<{ total: number; published: number; drafts: number }>();
  return row ? { total: Number(row.total), published: Number(row.published), drafts: Number(row.drafts) } : null;
}

export interface AuthorCard {
  displayName: string;
  avatarUrl: string | null;
  bio: string;
}

/** 文章页作者卡：只暴露公开字段（不返回 email、github_id）。0006 列缺失时由调用方降级。 */
export async function getAuthorCardById(
  env: RuntimeEnv | null | undefined,
  userId: string | null,
): Promise<AuthorCard | null> {
  if (!env?.DB || !userId) return null;
  const row = await env.DB.prepare(
    'SELECT display_name AS displayName, avatar_url AS avatarUrl, bio FROM users WHERE id = ? AND active = 1 LIMIT 1',
  ).bind(userId).first<{ displayName: string; avatarUrl: string | null; bio: string | null }>();
  return row ? { displayName: row.displayName, avatarUrl: row.avatarUrl ?? null, bio: row.bio ?? '' } : null;
}
