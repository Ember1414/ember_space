import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { D1DatabaseLike, D1PreparedStatementLike } from './db';
import { fetchRepositories, getGitHubCatalog, getGitHubSyncStatus, githubSyncFetcher, normalizeContributions, normalizeRepositories, syncGitHub, SyncBusyError } from './github-sync';

const databases: DatabaseSync[] = [];
function database(): { sql: DatabaseSync; db: D1DatabaseLike } {
  const sql = new DatabaseSync(':memory:');
  databases.push(sql);
  for (const migration of ['0001_initial', '0011_projects', '0013_external_snapshots']) {
    sql.exec(readFileSync(new URL(`../../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  const prepare = (query: string, parameters: SQLInputValue[] = []): D1PreparedStatementLike => ({
    bind: (...values) => prepare(query, values as SQLInputValue[]),
    first: async <T>() => (sql.prepare(query).get(...parameters) as T | undefined) ?? null,
    all: async <T>() => ({ results: sql.prepare(query).all(...parameters) as T[], success: true, meta: {} }),
    run: async () => ({ results: [], success: true, meta: { changes: Number(sql.prepare(query).run(...parameters).changes) } }),
  });
  const db: D1DatabaseLike = { prepare, batch: async (statements) => Promise.all(statements.map((statement) => statement.run())) };
  return { sql, db };
}
afterEach(() => databases.splice(0).forEach((sql) => sql.close()));

function repo(name = 'ember_space') {
  return { name, description: 'GitHub description', language: 'Astro', stargazers_count: 42, forks_count: 7,
    html_url: `https://github.com/Ember1414/${name}`, homepage: 'https://example.com', fork: false,
    pushed_at: '2026-11-28T00:00:00Z', topics: ['astro'] };
}

const contributions = { contributions: [{ date: '2026-11-28', count: 3, level: 2 }] };

describe('read-only GitHub synchronization', () => {
  it('authenticates only GitHub public GETs and never forwards app credentials or follows redirects', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
    const authenticated = githubSyncFetcher({ GITHUB_CLIENT_ID:'test-app', GITHUB_CLIENT_SECRET:'test-secret' }, fetcher);
    await authenticated('https://api.github.com/users/Ember1414/repos', { headers: { 'If-None-Match':'cached' } });
    const githubRequest = fetcher.mock.calls[0][1]!;
    expect(new Headers(githubRequest.headers).get('Authorization')).toBe(`Basic ${btoa('test-app:test-secret')}`);
    expect(new Headers(githubRequest.headers).get('If-None-Match')).toBe('cached');
    expect(githubRequest.redirect).toBe('manual');
    await authenticated('https://github-contributions-api.jogruber.de/v4/Ember1414', { headers: { Authorization:'must-not-forward' } });
    expect(new Headers(fetcher.mock.calls[1][1]!.headers).has('Authorization')).toBe(false);
    await expect(authenticated('https://api.github.com/repos/Ember1414/ember_space', {method:'PATCH'})).rejects.toThrow('仅允许读取');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('fetches every repository page and reuses conditional 304 responses', async () => {
    const first = Array.from({ length: 100 }, (_, index) => ({ ...repo(`repo-${index}`), fork: index === 0 }));
    const initialFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(first, { headers: { etag: 'page-one' } }))
      .mockResolvedValueOnce(Response.json([repo('last')], { headers: { etag: 'page-two' } }));
    const initial = await fetchRepositories('Ember1414', null, initialFetch);
    expect(initial.repositories).toHaveLength(100);
    expect(initial.repositories.some((item) => item.name === 'last')).toBe(true);
    expect(initial.repositories.some((item) => item.name === 'repo-0')).toBe(false);
    const cachedFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 304 }));
    const cached = await fetchRepositories('Ember1414', initial, cachedFetch);
    expect(cached).toEqual(initial);
    expect(cachedFetch.mock.calls[0][1]?.headers).toMatchObject({ 'If-None-Match': 'page-one' });
    expect(cachedFetch.mock.calls[1][1]?.headers).toMatchObject({ 'If-None-Match': 'page-two' });
  });

  it('retains the last successful snapshot when GitHub fails without changing curated content', async () => {
    const { sql, db } = database();
    const curatedBefore = sql.prepare('SELECT * FROM projects').all();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input).includes('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json(String(input).includes('jogruber.de') ? contributions : [repo()]);
    });
    await syncGitHub(db, fetcher, new Date('2026-11-28T00:00:00Z'));
    const synced = await getGitHubCatalog(db);
    expect(synced.source).toBe('database');
    expect(synced.repositories[0].stargazers_count).toBe(42);
    expect(synced.contributions?.total).toBe(3);
    expect(sql.prepare('SELECT * FROM projects').all()).toEqual(curatedBefore);
    await syncGitHub(db, vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 })), new Date('2026-11-28T01:00:00Z'));
    expect(await getGitHubCatalog(db)).toEqual(synced);
    const status = await getGitHubSyncStatus(db);
    expect(status.lastError).toContain('503');
    expect(status.lastSuccessAt).toBe('2026-11-28T00:00:00.000Z');
    expect(status.lockedUntil).toBeNull();
    expect(sql.prepare('SELECT * FROM projects').all()).toEqual(curatedBefore);
  });

  it('stores release metadata separately and blocks frequent manual syncs before network access', async () => {
    const { db } = database();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => Response.json(String(input).includes('/releases/latest')
      ? { tag_name: 'v2', html_url: 'https://github.com/Ember1414/ember_space/releases/tag/v2', published_at: '2026-11-27T00:00:00Z' }
      : String(input).includes('jogruber.de') ? contributions : [repo()]));
    await syncGitHub(db, fetcher, new Date('2026-11-28T00:00:00Z'));
    expect((await getGitHubCatalog(db)).repositories[0].latest_release?.tag).toBe('v2');
    const noNetwork = vi.fn<typeof fetch>();
    await expect(syncGitHub(db, noNetwork, new Date('2026-11-28T00:01:00Z'))).rejects.toBeInstanceOf(SyncBusyError);
    expect(noNetwork).not.toHaveBeenCalled();
  });

  it('uses the bundled snapshot when storage is missing or corrupt', async () => {
    const { sql, db } = database();
    const fallback = await getGitHubCatalog();
    sql.prepare('INSERT INTO external_snapshots VALUES (?, ?, ?)').run('github:repositories', '{broken', '2026-11-28');
    expect(await getGitHubCatalog(db)).toEqual(fallback);
  });

  it('allows only one simultaneous sync to acquire the shared lease', async () => {
    const { db } = database();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => Response.json(String(input).includes('jogruber.de') ? contributions : []));
    const outcomes = await Promise.allSettled([
      syncGitHub(db, fetcher, new Date('2026-11-28T00:00:00Z')),
      syncGitHub(db, fetcher, new Date('2026-11-28T00:00:00Z')),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const denied = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(denied && denied.status === 'rejected' && denied.reason).toBeInstanceOf(SyncBusyError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('removes unsafe homepage URLs and rejects malformed third-party payloads', () => {
    expect(normalizeRepositories([{ ...repo(), homepage: 'javascript:alert(1)' }])[0].homepage).toBeNull();
    expect(() => normalizeRepositories({ message: 'rate limited' })).toThrow();
    expect(() => normalizeContributions({ contributions: [] }, '2026-11-28')).toThrow();
    expect(() => normalizeContributions({ contributions: [{ date: 'invalid', count: 3 }] }, '2026-11-28')).toThrow();
  });
});
