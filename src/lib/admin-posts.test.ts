import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { D1DatabaseLike, D1PreparedStatementLike } from './db';
import { getPostById, getPostContext, getPostOverview, getPublishedPostPage } from './db';
import { findManagedPost, moveManagedPost, updateManagedPost } from './admin-posts';
import { createPostPreview, publishScheduledPosts, resolvePostPreview } from './post-workflow';
import { parsePostInput, type PostInput } from './posts/input';
import { isImageReferenced, referencedImageKeys } from './image-references';
import { revisionDiff } from './admin/revision-diff';
import { rebuildSearchIndex, syncSearchIndex } from './search-index';
import { searchPublishedPosts } from './search';

const databases: DatabaseSync[] = [];
vi.mock('cloudflare:workers', () => ({ env: {} }));
const time = '2026-11-28T00:00:00.000Z';
function database(search = false) {
  const sql = new DatabaseSync(':memory:'); databases.push(sql);
  const directory = new URL(search ? '../../search-migrations/' : '../../migrations/', import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(file, directory), 'utf8'));
  }
  const prepare = (query: string, parameters: SQLInputValue[] = []): D1PreparedStatementLike => ({
    bind: (...values) => prepare(query, values as SQLInputValue[]),
    first: async <T>() => (sql.prepare(query).get(...parameters) as T | undefined) ?? null,
    all: async <T>() => ({ results: sql.prepare(query).all(...parameters) as T[], success: true, meta: {} }),
    run: async () => ({ results: [], success: true, meta: { changes: Number(sql.prepare(query).run(...parameters).changes) } }),
  });
  const db: D1DatabaseLike = { prepare, batch: async (statements) => {
    sql.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.run()); sql.exec('COMMIT'); return results; }
    catch (error) { sql.exec('ROLLBACK'); throw error; }
  } };
  if (search) return { db, sql };
  for (const role of ['owner', 'editor', 'reader']) {
    sql.prepare(`INSERT INTO users (id, email, display_name, password_hash, password_salt, role, created_at, updated_at)
      VALUES (?, ?, ?, '', '', ?, ?, ?)`).run(role, `${role}@example.com`, role, role, time, time);
  }
  sql.prepare(`INSERT INTO posts (id, slug, title, description, body, pub_date, author_id, created_at, updated_at)
    VALUES ('post-1', 'article', 'Article', 'Description', '# Original', '2026-11-28', 'editor', ?, ?)`).run(time, time);
  return { db, sql };
}
const post: PostInput = { slug: 'article', title: 'Changed', description: 'Description', body: '# New', pubDate: '2026-11-28',
  updatedDate: null, tags: ['D1'], lang: 'zh', cover: null, coverAlt: null, featured: false, series: null, translationKey: null, status: 'draft' };
const options = { id: 'post-1', expectedVersion: 1, now: time, userId: 'editor', owner: false };
afterEach(() => databases.splice(0).forEach((sql) => sql.close()));

describe('transactional editorial workflow', () => {
  it('saves only the winning revision, rejecting stale updates and preserving raw Markdown', async () => {
    const { db, sql } = database();
    expect(await updateManagedPost(db, { ...post, body: '  code\n\n' }, options)).toBe(true);
    expect(await updateManagedPost(db, post, options)).toBe(false);
    expect((await findManagedPost(db, 'post-1'))?.body).toBe('  code\n\n');
    const rows = sql.prepare('SELECT * FROM post_revisions').all();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(String(rows[0].snapshot)).body).toBe('# Original');
  });
  it('checks active role, author, owner and archive restrictions in the write', async () => {
    const { db, sql } = database();
    expect(await updateManagedPost(db, post, { ...options, userId: 'reader' })).toBe(false);
    expect(await updateManagedPost(db, post, { ...options, userId: 'reader', owner: true })).toBe(false);
    sql.exec("UPDATE users SET role = 'reader' WHERE id = 'editor'");
    expect(await updateManagedPost(db, post, options)).toBe(false);
    sql.exec("UPDATE users SET role = 'editor', active = 0 WHERE id = 'editor'");
    expect(await updateManagedPost(db, post, options)).toBe(false);
    sql.exec("UPDATE users SET active = 1 WHERE id = 'editor'; UPDATE posts SET status = 'archived'");
    expect(await updateManagedPost(db, post, options)).toBe(false);
    expect(await updateManagedPost(db, post, { ...options, userId: 'owner', owner: true })).toBe(true);
  });
  it('rolls back revision creation on slug conflicts', async () => {
    const { db, sql } = database();
    sql.exec("INSERT INTO posts (id, slug, title, pub_date, created_at, updated_at) VALUES ('other', 'taken', 'Other', '2026-11-28', '', '')");
    await expect(updateManagedPost(db, { ...post, slug: 'taken' }, options)).rejects.toThrow(/UNIQUE/);
    expect(sql.prepare('SELECT * FROM post_revisions').all()).toHaveLength(0);
    expect((await findManagedPost(db, 'post-1'))?.version).toBe(1);
  });
  it('bounds history by version count and bytes and protects images in old content', async () => {
    const { db, sql } = database();
    for (let version = 1; version <= 24; version++) {
      await updateManagedPost(db, { ...post, body: String(version) }, { ...options, expectedVersion: version });
    }
    expect(sql.prepare('SELECT * FROM post_revisions').all()).toHaveLength(20);
    await updateManagedPost(db, { ...post, body: '![](/images/history.png)' }, { ...options, expectedVersion: 25 });
    await updateManagedPost(db, post, { ...options, expectedVersion: 26 });
    expect(await isImageReferenced(db, 'history.png')).toBe(true);
    for (let version = 27; version <= 36; version++) {
      await updateManagedPost(db, { ...post, body: '大'.repeat(490000) }, { ...options, expectedVersion: version });
    }
    const usage = sql.prepare('SELECT sum(length(CAST(snapshot AS BLOB))) AS bytes FROM post_revisions').get();
    expect(Number(usage?.bytes)).toBeLessThanOrEqual(4194304);
  });
  it('restores trash as drafts, clears schedules and preserves owner withdrawal', async () => {
    const { db, sql } = database();
    sql.exec("UPDATE posts SET status = 'published', publish_at = '2026-11-30T00:00:00.000Z'");
    expect(await moveManagedPost(db, options, false)).toBe(true);
    expect(await updateManagedPost(db, post, { ...options, expectedVersion: 2 })).toBe(false);
    expect(await moveManagedPost(db, { ...options, expectedVersion: 2 }, true)).toBe(true);
    expect(await findManagedPost(db, 'post-1')).toMatchObject({ deletedAt: null, status: 'draft', publishAt: null });
    sql.exec("UPDATE posts SET status = 'archived'");
    expect(await moveManagedPost(db, { ...options, expectedVersion: 3 }, false)).toBe(true);
    expect(await moveManagedPost(db, { ...options, expectedVersion: 4 }, true)).toBe(false);
    expect(await moveManagedPost(db, { ...options, expectedVersion: 4, userId: 'owner', owner: true }, true)).toBe(true);
    expect((await findManagedPost(db, 'post-1'))?.status).toBe('archived');
  });
  it('publishes only due drafts by active authors, once, with a revision', async () => {
    const { db, sql } = database();
    sql.exec(`UPDATE posts SET publish_at = '${time}'`);
    sql.exec(`INSERT INTO posts (id, slug, title, pub_date, created_at, updated_at, author_id, status, deleted_at, publish_at)
      VALUES ('archive', 'archive', 'Archived', '2026-11-28', '', '', 'editor', 'archived', NULL, '${time}'),
      ('trash', 'trash', 'Trash', '2026-11-28', '', '', 'editor', 'draft', '${time}', '${time}'),
      ('later', 'later', 'Later', '2026-11-28', '', '', 'editor', 'draft', NULL, '2026-12-01T00:00:00.000Z')`);
    sql.exec("UPDATE users SET active = 0 WHERE id = 'editor'");
    expect(await publishScheduledPosts(db, new Date(time))).toBe(0);
    sql.exec("UPDATE users SET active = 1, role = 'reader' WHERE id = 'editor'");
    expect(await publishScheduledPosts(db, new Date(time))).toBe(0);
    sql.exec("UPDATE users SET role = 'editor' WHERE id = 'editor'");
    expect(await publishScheduledPosts(db, new Date(time))).toBe(1);
    expect(await publishScheduledPosts(db, new Date(time))).toBe(0);
    expect(await findManagedPost(db, 'post-1')).toMatchObject({ version: 2, status: 'published', publishAt: null });
    expect(sql.prepare('SELECT * FROM post_revisions').all()).toHaveLength(1);
  });
  it('expires, rotates and revokes previews as roles and article state change', async () => {
    const { db, sql } = database();
    const now = new Date(time);
    expect(await createPostPreview(db, 'post-1', 'reader', now)).toBeNull();
    const first = (await createPostPreview(db, 'post-1', 'editor', now))!;
    expect(await resolvePostPreview(db, first.token, now)).toBe('post-1');
    expect(await resolvePostPreview(db, first.token, new Date(first.expiresAt))).toBeNull();
    const second = (await createPostPreview(db, 'post-1', 'editor', now))!;
    expect(await resolvePostPreview(db, first.token, now)).toBeNull();
    sql.exec("UPDATE users SET role = 'reader' WHERE id = 'editor'");
    expect(await resolvePostPreview(db, second.token, now)).toBeNull();
    sql.exec("UPDATE users SET role = 'editor' WHERE id = 'editor'; UPDATE posts SET status = 'archived'");
    expect(await resolvePostPreview(db, second.token, now)).toBeNull();
    const owner = (await createPostPreview(db, 'post-1', 'owner', now))!;
    expect(await resolvePostPreview(db, owner.token, now)).toBe('post-1');
    await moveManagedPost(db, { ...options, userId: 'owner', owner: true }, false);
    expect(await resolvePostPreview(db, owner.token, now)).toBeNull();
    expect(sql.prepare('SELECT * FROM post_preview_tokens').all()).toHaveLength(0);
  });
});

it('validates schedule timezone, calendar and draft-only semantics', () => {
  expect(parsePostInput({ ...post, publishAt: '2026-11-29T00:00:00.000Z' }).ok).toBe(true);
  for (const publishAt of ['2026-11-29T08:00:00+08:00', '2026-02-31T00:00:00.000Z', 'bad', 123]) {
    expect(parsePostInput({ ...post, publishAt }).ok).toBe(false);
  }
  expect(parsePostInput({ ...post, status: 'published', publishAt: time }).ok).toBe(false);
});
it('compares Markdown in linear time with bounded excerpts', () => {
  expect(revisionDiff('same\nold\nend', 'same\nnew\nend')).toMatchObject({ line: 2, removed: 1, added: 1, before: 'old', after: 'new' });
  expect(revisionDiff('same', 'same')).toMatchObject({ removed: 0, added: 0 });
  expect(revisionDiff('', 'line\n'.repeat(10000)).after.length).toBeLessThan(1100);
});

it('protects uploaded link icons in both gallery hints and deletion checks', async () => {
  const { db, sql } = database();
  sql.prepare(`INSERT INTO links(id, title, url, category, icon_url, created_at, updated_at)
    VALUES ('link-icon', 'Website', 'https://example.com', 'resource', '/images/link-icon.png', ?, ?)`)
    .run(time, time);
  expect(await isImageReferenced(db, 'link-icon.png')).toBe(true);
  expect(await referencedImageKeys(db, ['link-icon.png', 'unused.png'])).toEqual(new Set(['link-icon.png']));
});

it('paginates public articles and tags while counting all live content and selecting old featured posts', async () => {
  const { db, sql } = database();
  for (let index = 1; index <= 26; index++) {
    sql.prepare(`INSERT INTO posts (id, slug, title, description, body, pub_date, tags, lang, featured, status, author_id, created_at, updated_at)
      VALUES (?, ?, 'Public', 'Summary', '# Body', '2026-11-28', '["D1"]', 'zh', ?, 'published', 'owner', ?, ?)`)
      .run(`public-${index}`, `public-${index}`, index === 1 ? 1 : 0, String(index).padStart(3, '0'), time);
  }
  sql.exec("UPDATE posts SET deleted_at = '2026-11-28T00:00:00.000Z' WHERE id = 'public-26'");
  const first = await getPublishedPostPage({ DB: db }, 'zh');
  const second = await getPublishedPostPage({ DB: db }, 'zh', 2, 'D1');
  const last = await getPublishedPostPage({ DB: db }, 'zh', 999, 'D1');
  expect(first).toMatchObject({ total: 25, page: 1, pages: 3 });
  expect(first.posts).toHaveLength(12);
  expect(second.posts).toHaveLength(12);
  expect(last).toMatchObject({ page: 3, total: 25 });
  expect(last.posts).toHaveLength(1);
  expect(new Set([...first.posts, ...second.posts, ...last.posts].map((row) => row.id)).size).toBe(25);
  expect((await getPublishedPostPage({ DB: db }, 'en')).total).toBe(0);
  const overview = await getPostOverview({ DB: db }, 'zh');
  expect(overview).toMatchObject({ total: 25, tagCount: 1, topics: [{ tag: 'D1', count: 25 }] });
  expect(overview.featured[0].id).toBe('public-1');
  const middle = (await getPostById({ DB: db }, 'public-12'))!;
  const context = await getPostContext({ DB: db }, middle);
  expect(context.newer?.id).toBe('public-13');
  expect(context.older?.id).toBe('public-11');
  expect(context.related).toHaveLength(3);
  expect(context.related.every((row) => row.id !== middle.id && row.id !== 'public-26')).toBe(true);
});

it('indexes public content separately, includes pending edits immediately and rechecks withdrawals in the primary DB', async () => {
  const { db, sql } = database();
  const index = database(true);
  await updateManagedPost(db, { ...post, status: 'published', body: '独立搜索库 with release notes' }, options);
  expect(await syncSearchIndex(db, index.db)).toBe(1);
  expect(sql.prepare('SELECT * FROM search_index_queue').all()).toHaveLength(0);
  expect(index.sql.prepare('SELECT * FROM search_documents').all()).toHaveLength(1);
  expect(await searchPublishedPosts(db, { query: '搜索库', lang: 'zh', limit: 10 }, index.db)).toHaveLength(1);
  await updateManagedPost(db, { ...post, status: 'published', body: 'newly edited phrase' }, { ...options, expectedVersion: 2 });
  expect(await searchPublishedPosts(db, { query: 'newly edited', lang: 'zh', limit: 10 }, index.db)).toHaveLength(1);
  expect(await searchPublishedPosts(db, { query: '搜索库', lang: 'zh', limit: 10 }, index.db)).toHaveLength(0);
  await updateManagedPost(db, { ...post, status: 'archived' }, { ...options, expectedVersion: 3, userId: 'owner', owner: true });
  expect(await searchPublishedPosts(db, { query: 'release', lang: 'zh', limit: 10 }, index.db)).toHaveLength(0);
  expect(await syncSearchIndex(db, index.db)).toBe(1);
  expect(index.sql.prepare('SELECT * FROM search_documents').all()).toHaveLength(0);
  expect(sql.prepare("SELECT name FROM sqlite_master WHERE sql LIKE '%VIRTUAL TABLE%'").all()).toHaveLength(0);
});

it('keeps the outbox on index failures or concurrent edits, and never copies drafts', async () => {
  const { db, sql } = database();
  const index = database(true);
  const failing = { ...index.db, batch: async () => { throw new Error('offline'); } };
  await expect(syncSearchIndex(db, failing)).rejects.toThrow('offline');
  expect(sql.prepare('SELECT * FROM search_index_queue').all()).toHaveLength(1);
  await syncSearchIndex(db, index.db);
  expect(index.sql.prepare('SELECT * FROM search_documents').all()).toHaveLength(0);
  await updateManagedPost(db, { ...post, status: 'published', body: 'old phrase' }, options);
  const concurrent = { ...index.db, batch: async (statements: D1PreparedStatementLike[]) => {
    const result = await index.db.batch(statements);
    await updateManagedPost(db, { ...post, status: 'published', body: 'new phrase' }, { ...options, expectedVersion: 2 });
    return result;
  } };
  await syncSearchIndex(db, concurrent);
  expect(sql.prepare('SELECT * FROM search_index_queue').all()).toHaveLength(1);
  await syncSearchIndex(db, index.db);
  expect(index.sql.prepare('SELECT body FROM search_documents').get()?.body).toBe('new phrase');
  sql.exec("DELETE FROM posts WHERE id = 'post-1'");
  await syncSearchIndex(db, index.db);
  expect(index.sql.prepare('SELECT * FROM search_documents').all()).toHaveLength(0);
});

it('serializes index writers and rebuilds after restoring a backup with lower versions', async () => {
  const { db, sql } = database();
  const index = database(true);
  await updateManagedPost(db, { ...post, status: 'published', body: 'first version' }, options);
  const oldWorker = { ...index.db, batch: async (statements: D1PreparedStatementLike[]) => {
    expect(await syncSearchIndex(db, index.db)).toBe(0);
    await updateManagedPost(db, { ...post, status: 'published', body: 'newest version' }, { ...options, expectedVersion: 2 });
    return index.db.batch(statements);
  } };
  await syncSearchIndex(db, oldWorker);
  expect(sql.prepare('SELECT * FROM search_index_queue').all()).toHaveLength(1);
  await syncSearchIndex(db, index.db);
  expect(index.sql.prepare('SELECT body FROM search_documents').get()?.body).toBe('newest version');
  sql.exec("UPDATE posts SET version = 1, body = 'backup content'");
  await rebuildSearchIndex(db, index.db);
  await syncSearchIndex(db, index.db);
  expect(index.sql.prepare('SELECT body FROM search_documents').get()?.body).toBe('backup content');
});
