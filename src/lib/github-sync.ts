import type { D1DatabaseLike } from './db';
import { SITE } from '../consts';
import { getCachedGitHubRepos, repositoryUrlKey, sortRepositoriesByPushDate, type Repo } from './github';
import { bundledContributionsFetchedAt, contributionsFromDays, getCachedContributions, type ContributionDay, type ContributionSnapshot } from './contributions';

const REPOSITORIES = 'github:repositories';
const CONTRIBUTIONS = 'github:contributions';
const JOB = 'github-sync';
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
export const SYNC_COOLDOWN_MS = 5 * 60_000;

interface RepositoryPage { etag: string | null; items: Repo[]; count: number; }
export interface RepositorySnapshot { repositories: Repo[]; pages: RepositoryPage[]; }
interface SnapshotRow { source: string; payload: string; updatedAt: string; }
export interface SyncJob {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lockedUntil: string | null;
}

interface Catalog {
  repositories: Repo[];
  contributions: ReturnType<typeof getCachedContributions>;
  repositoriesSyncedAt: string | null;
  contributionsSyncedAt: string | null;
  source: 'database' | 'bundled';
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function webUrl(value: unknown, githubOnly = false): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && (!githubOnly || url.hostname === 'github.com') ? url.href : null;
  } catch { return null; }
}

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' ? value.slice(0, max) : null;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function normalizeRepositories(input: unknown): Repo[] {
  if (!Array.isArray(input)) throw new Error('GitHub 仓库响应格式无效。');
  return input.filter((item) => object(item)?.private !== true).map((item) => {
    const raw = object(item);
    if (!raw || typeof raw.name !== 'string' || !raw.name || !webUrl(raw.html_url, true)) {
      throw new Error('GitHub 仓库响应缺少必要字段。');
    }
    const pushedAt = typeof raw.pushed_at === 'string' && Number.isFinite(Date.parse(raw.pushed_at))
      ? raw.pushed_at : typeof raw.updated_at === 'string' && Number.isFinite(Date.parse(raw.updated_at)) ? raw.updated_at : '1970-01-01T00:00:00.000Z';
    const release = object(raw.latest_release);
    return {
      name: raw.name.slice(0, 100), description: text(raw.description, 500), language: text(raw.language, 80),
      stargazers_count: count(raw.stargazers_count), forks_count: count(raw.forks_count),
      html_url: webUrl(raw.html_url, true)!, homepage: webUrl(raw.homepage), fork: raw.fork === true,
      archived: raw.archived === true, pushed_at: pushedAt,
      topics: Array.isArray(raw.topics) ? raw.topics.filter((tag): tag is string => typeof tag === 'string').slice(0, 20).map((tag) => tag.slice(0, 50)) : [],
      latest_release: release && typeof release.tag === 'string' && webUrl(release.url, true)
        ? { tag: release.tag.slice(0, 100), url: webUrl(release.url, true)!, publishedAt: text(release.publishedAt, 40) } : null,
    };
  });
}

/** Bound all third-party responses before buffering them in a Worker. */
async function readJson(response: Response, maximumBytes = 2 * 1024 * 1024): Promise<unknown> {
  if (!response.body || Number(response.headers.get('content-length')) > maximumBytes) throw new Error('同步响应过大或为空。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let source = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maximumBytes) { await reader.cancel(); throw new Error('同步响应超过大小限制。'); }
      source += decoder.decode(value, { stream: true });
    }
    source += decoder.decode();
    return JSON.parse(source);
  } finally { reader.releaseLock(); }
}

const githubHeaders = { Accept: 'application/vnd.github+json', 'User-Agent': 'ember-catalog-sync', 'X-GitHub-Api-Version': '2022-11-28' };

/** OAuth application credentials authenticate public GETs without repository scopes.
 * Keep them on the site's server, and never send them to contribution providers. */
export function githubSyncFetcher(credentials: { GITHUB_CLIENT_ID?: string; GITHUB_CLIENT_SECRET?: string }, fetcher: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.delete('Authorization');
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url.origin === 'https://api.github.com') {
      if (method.toUpperCase() !== 'GET') throw new Error('GitHub 同步仅允许读取公开数据。');
      if (credentials.GITHUB_CLIENT_ID && credentials.GITHUB_CLIENT_SECRET) {
        headers.set('Authorization', `Basic ${btoa(`${credentials.GITHUB_CLIENT_ID}:${credentials.GITHUB_CLIENT_SECRET}`)}`);
      }
    }
    return fetcher(input, { ...init, method, headers, redirect: 'manual' });
  };
}

export async function fetchRepositories(
  username: string,
  previous: RepositorySnapshot | null,
  fetcher: typeof fetch = fetch,
  signal: AbortSignal = AbortSignal.timeout(25_000),
): Promise<RepositorySnapshot> {
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(username)) throw new Error('GitHub 用户名配置无效。');
  const pages: RepositoryPage[] = [];
  for (let index = 0; index < MAX_PAGES; index++) {
    const old = previous?.pages[index];
    const response = await fetcher(`https://api.github.com/users/${encodeURIComponent(username)}/repos?type=owner&sort=full_name&per_page=${PAGE_SIZE}&page=${index + 1}`, {
      headers: { ...githubHeaders, ...(old?.etag ? { 'If-None-Match': old.etag } : {}) }, signal,
    });
    let page: RepositoryPage;
    if (response.status === 304 && old) page = old;
    else {
      if (!response.ok) throw new Error(`GitHub 仓库读取失败（HTTP ${response.status}）。`);
      const raw = await readJson(response);
      const items = normalizeRepositories(raw);
      page = { items, etag: response.headers.get('etag'), count: (raw as unknown[]).length };
    }
    pages.push(page);
    if (page.count < PAGE_SIZE) {
      const byUrl = new Map(pages.flatMap((part) => part.items).filter((repo) => !repo.fork).map((repo) => [repositoryUrlKey(repo.html_url), repo]));
      return { pages, repositories: sortRepositoriesByPushDate([...byUrl.values()]) };
    }
  }
  throw new Error('仓库数量超过单次同步上限；已保留旧快照。');
}

export function normalizeContributions(input: unknown, fetchedAt: string): ContributionSnapshot {
  const raw = object(input);
  if (!Array.isArray(raw?.contributions) || raw.contributions.length < 1 || raw.contributions.length > 400) throw new Error('贡献数据格式无效。');
  const byDate = new Map<string, ContributionDay>();
  for (const value of raw.contributions) {
    const day = object(value);
    if (!day || typeof day.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)
      || !Number.isFinite(Date.parse(`${day.date}T00:00:00Z`)) || new Date(`${day.date}T00:00:00Z`).toISOString().slice(0, 10) !== day.date
      || typeof day.count !== 'number' || !Number.isSafeInteger(day.count) || day.count < 0) {
      throw new Error('贡献数据包含无效日期或次数。');
    }
    byDate.set(day.date, { date: day.date, count: day.count, level: Math.min(4, count(day.level)) as ContributionDay['level'] });
  }
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  return { fetchedAt, days, total: days.reduce((sum, day) => sum + day.count, 0) };
}

async function readSnapshots(db: D1DatabaseLike): Promise<SnapshotRow[]> {
  const result = await db.prepare('SELECT source, payload, updated_at AS updatedAt FROM external_snapshots WHERE source IN (?, ?)')
    .bind(REPOSITORIES, CONTRIBUTIONS).all<SnapshotRow>();
  return result.results;
}

function readRepositorySnapshot(value: unknown): RepositorySnapshot | null {
  const raw = object(value);
  if (!raw || !Array.isArray(raw.repositories) || !Array.isArray(raw.pages)) return null;
  try {
    const pages = raw.pages.map((value) => {
      const page = object(value);
      if (!page || typeof page.count !== 'number' || !Number.isInteger(page.count) || page.count < 0 || page.count > PAGE_SIZE) throw new Error('invalid page');
      return { items: normalizeRepositories(page.items), count: page.count, etag: text(page.etag, 300) };
    });
    return { repositories: normalizeRepositories(raw.repositories), pages };
  } catch { return null; }
}

export async function getGitHubCatalog(db?: D1DatabaseLike): Promise<Catalog> {
  const fallback: Catalog = { repositories: getCachedGitHubRepos(), contributions: getCachedContributions(),
    repositoriesSyncedAt: null, contributionsSyncedAt: bundledContributionsFetchedAt, source: 'bundled' };
  if (!db) return fallback;
  try {
    const rows = await readSnapshots(db);
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payload);
        if (!Number.isFinite(Date.parse(row.updatedAt))) continue;
        if (row.source === REPOSITORIES && Array.isArray(payload.repositories)) {
          fallback.repositories = sortRepositoriesByPushDate(normalizeRepositories(payload.repositories));
          fallback.repositoriesSyncedAt = row.updatedAt;
          fallback.source = 'database';
        } else if (row.source === CONTRIBUTIONS && Array.isArray(payload.days) && payload.days.length) {
          const checked = normalizeContributions({ contributions: payload.days }, row.updatedAt);
          fallback.contributions = contributionsFromDays(checked.total, checked.days);
          fallback.contributionsSyncedAt = row.updatedAt;
        }
      } catch { /* Retain the bundled snapshot when an individual stored value is corrupt. */ }
    }
  } catch { /* First deployment or temporary D1 failure: keep the bundled snapshot. */ }
  return fallback;
}

export async function getGitHubSyncStatus(db: D1DatabaseLike): Promise<SyncJob & { repositoryCount: number; repositoriesSyncedAt: string | null; contributionsSyncedAt: string | null }> {
  const [row, catalog] = await Promise.all([
    db.prepare('SELECT last_attempt_at AS lastAttemptAt, last_success_at AS lastSuccessAt, last_error AS lastError, locked_until AS lockedUntil FROM maintenance_jobs WHERE name = ?')
      .bind(JOB).first<SyncJob>(),
    getGitHubCatalog(db),
  ]);
  return { lastAttemptAt: row?.lastAttemptAt ?? null, lastSuccessAt: row?.lastSuccessAt ?? null, lastError: row?.lastError ?? null,
    lockedUntil: row?.lockedUntil ?? null, repositoryCount: catalog.repositories.length,
    repositoriesSyncedAt: catalog.repositoriesSyncedAt, contributionsSyncedAt: catalog.contributionsSyncedAt };
}

export class SyncBusyError extends Error {}

async function saveSnapshot(db: D1DatabaseLike, source: string, value: unknown, now: string): Promise<void> {
  const payload = JSON.stringify(value);
  if (new TextEncoder().encode(payload).byteLength > 1_500_000) throw new Error('同步快照过大；已保留旧快照。');
  await db.prepare(`INSERT INTO external_snapshots (source, payload, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(source) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
    WHERE external_snapshots.updated_at <= excluded.updated_at`).bind(source, payload, now).run();
}

/** Only external_snapshots and job status are written; curated projects are always read-only here. */
export async function syncGitHub(db: D1DatabaseLike, fetcher: typeof fetch = fetch, now = new Date()): Promise<void> {
  const iso = now.toISOString();
  const token = crypto.randomUUID();
  const acquired = await db.prepare(`INSERT INTO maintenance_jobs (name, last_attempt_at, locked_until, lock_token) VALUES (?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, locked_until = excluded.locked_until, lock_token = excluded.lock_token
    WHERE (maintenance_jobs.locked_until IS NULL OR maintenance_jobs.locked_until <= ?)
      AND (maintenance_jobs.last_attempt_at IS NULL OR maintenance_jobs.last_attempt_at <= ?)`)
    .bind(JOB, iso, new Date(now.getTime() + 90_000).toISOString(), token, iso, new Date(now.getTime() - SYNC_COOLDOWN_MS).toISOString()).run();
  if (Number(acquired.meta.changes) !== 1) throw new SyncBusyError('同步正在进行或距离上次同步不足 5 分钟。');
  const errors: string[] = [];
  try {
    const username = new URL(SITE.social.github).pathname.split('/').filter(Boolean)[0] ?? '';
    const rows = await readSnapshots(db);
    let previous: RepositorySnapshot | null = null;
    try { previous = readRepositorySnapshot(JSON.parse(rows.find((row) => row.source === REPOSITORIES)?.payload ?? 'null')); } catch { /* No usable previous snapshot. */ }
    const signal = AbortSignal.timeout(25_000);
    try {
      const snapshot = await fetchRepositories(username, previous, fetcher, signal);
      const projects = await db.prepare('SELECT DISTINCT repo_url AS repoUrl FROM projects WHERE repo_url IS NOT NULL AND visible = 1 LIMIT 20').all<{ repoUrl: string }>();
      const curatedKeys = new Set(projects.results.map((project) => repositoryUrlKey(project.repoUrl)));
      const oldByKey = new Map((previous?.repositories ?? []).map((repo) => [repositoryUrlKey(repo.html_url), repo]));
      for (const repo of snapshot.repositories) {
        repo.latest_release = oldByKey.get(repositoryUrlKey(repo.html_url))?.latest_release ?? null;
        if (!curatedKeys.has(repositoryUrlKey(repo.html_url))) continue;
        try {
          const path = new URL(repo.html_url).pathname;
          const response = await fetcher(`https://api.github.com/repos${path}/releases/latest`, { headers: githubHeaders, signal });
          if (response.status === 404) { repo.latest_release = null; continue; }
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const release = object(await readJson(response));
          if (!release || typeof release.tag_name !== 'string' || !webUrl(release.html_url, true)) throw new Error('无效响应');
          repo.latest_release = { tag: release.tag_name.slice(0, 100), url: webUrl(release.html_url, true)!, publishedAt: text(release.published_at, 40) };
        } catch { errors.push(`${repo.name} 最新版本暂时无法同步。`); }
      }
      await saveSnapshot(db, REPOSITORIES, snapshot, iso);
    } catch (error) { errors.push(error instanceof Error ? error.message : '仓库同步失败。'); }
    try {
      const response = await fetcher(`https://github-contributions-api.jogruber.de/v4/${encodeURIComponent(username)}?y=last`, { headers: { 'User-Agent': 'ember-catalog-sync' }, signal });
      if (!response.ok) throw new Error(`贡献数据读取失败（HTTP ${response.status}）。`);
      await saveSnapshot(db, CONTRIBUTIONS, normalizeContributions(await readJson(response), iso), iso);
    } catch (error) { errors.push(error instanceof Error ? error.message : '贡献同步失败。'); }
  } catch (error) { errors.push(error instanceof Error ? error.message : '同步失败。'); }
  finally {
    await db.prepare(`UPDATE maintenance_jobs SET last_success_at = CASE WHEN ? IS NULL THEN ? ELSE last_success_at END,
      last_error = ?, locked_until = NULL, lock_token = NULL WHERE name = ? AND lock_token = ?`)
      .bind(errors.length ? errors.join(' ').slice(0, 1000) : null, iso, errors.length ? errors.join(' ').slice(0, 1000) : null, JOB, token).run();
  }
}
