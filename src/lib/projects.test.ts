import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { D1DatabaseLike, D1PreparedStatementLike } from './db';
import { createProject, getAllProjects, hideProject, parseExpectedProjectVersion, parseProjectInput, ProjectRepositoryConflict, updateProject } from './projects';
import { projectRepositoryOptions } from './project-repositories';
import { repositoryUrlKey } from './repoUrl';

const databases: DatabaseSync[] = [];
function database() {
  const sql = new DatabaseSync(':memory:'); databases.push(sql);
  const directory = new URL('../../migrations/', import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(file, directory), 'utf8'));
  }
  const prepare = (query: string, parameters: SQLInputValue[] = []): D1PreparedStatementLike => ({
    bind: (...values) => prepare(query, values as SQLInputValue[]),
    first: async <T>() => (sql.prepare(query).get(...parameters) as T | undefined) ?? null,
    all: async <T>() => ({ results: sql.prepare(query).all(...parameters) as T[], success: true, meta: {} }),
    run: async () => ({ results: [], success: true, meta: { changes: Number(sql.prepare(query).run(...parameters).changes) } }),
  });
  sql.prepare(`INSERT INTO users (id, email, display_name, password_hash, password_salt, role, created_at, updated_at)
    VALUES ('owner', 'owner@example.com', 'Owner', '', '', 'owner', ?, ?)`).run(time, time);
  const db: D1DatabaseLike = { prepare, batch: async (statements) => Promise.all(statements.map((statement) => statement.run())) };
  return { sql, db };
}
const time = '2026-11-28T00:00:00.000Z';
afterEach(() => databases.splice(0).forEach((sql) => sql.close()));

const base = {
  name: 'Ember Project',
  summary: 'A project summary.',
  body: '## Details\n\nProject details.',
  lang: 'zh',
  year: 2026,
  tags: ['Astro'],
  highlights: ['A useful highlight'],
  featured: true,
  visible: true,
};

describe('project input', () => {
  it('normalizes a valid curated project', () => {
    const parsed = parseProjectInput(base);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.slug).toBe('ember-project');
      expect(parsed.value.tags).toEqual(['Astro']);
      expect(parsed.value.visible).toBe(true);
    }
  });

  it('accepts locally stored image paths and rejects missing detail content', () => {
    const valid = parseProjectInput({ ...base, cover: '/images/2026/11/example.webp', coverAlt: 'Project cover' });
    expect(valid.ok).toBe(true);
    const invalid = parseProjectInput({ ...base, body: '' });
    expect(invalid).toMatchObject({ ok: false, error: expect.stringContaining('详情') });
  });

  it('rejects non-owner-sized lists and invalid project versions', () => {
    const invalidTags = parseProjectInput({ ...base, tags: Array.from({ length: 13 }, (_, index) => `tag-${index}`) });
    expect(invalidTags).toMatchObject({ ok: false, error: expect.stringContaining('标签') });
    expect(parseExpectedProjectVersion(0).ok).toBe(false);
    expect(parseExpectedProjectVersion(2)).toEqual({ ok: true, value: 2 });
  });
});

describe('repository project management', () => {
  const repo = { name: 'ember_space', html_url: 'https://github.com/Ember1414/ember_space', description: null,
    language: 'Astro', topics: ['astro'], pushed_at: time, homepage: null, fork: false, stargazers_count: 5 };

  it('links imported projects and offers valid bilingual drafts without creating records', async () => {
    const { db } = database();
    const projects = await getAllProjects(db, undefined, true);
    const [option] = projectRepositoryOptions(projects, [repo]);
    expect(option.projectIds.zh).toBe('project-ember-space');
    expect(option.projectIds.en).toBeUndefined();
    expect(option.drafts.zh.slug).toBe('ember-space-2');
    for (const draft of Object.values(option.drafts)) expect(parseProjectInput({ ...draft }).ok).toBe(true);
    expect(option.drafts.en.summary).toBe('');
    expect(option.drafts.en.body).toContain(repo.html_url);
    expect(await getAllProjects(db, undefined, true)).toHaveLength(projects.length);
    await hideProject(db, 'project-ember-space', 1, time);
    expect(projectRepositoryOptions(await getAllProjects(db, undefined, true), [repo])[0].projectIds.zh).toBe('project-ember-space');
  });

  it('atomically prevents duplicate repository variants, including hidden projects, while permitting translations', async () => {
    const { db } = database();
    const parsed = parseProjectInput({ ...base, repoUrl: 'https://github.com/Owner/Example.git/?tab=readme#top' });
    if (!parsed.ok) throw new Error(parsed.error);
    const outcomes = await Promise.allSettled([
      createProject(db, parsed.value, 'owner', time),
      createProject(db, { ...parsed.value, slug: 'another', repoUrl: 'https://GITHUB.com/owner/example/' }, 'owner', time),
    ]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const winner = outcomes.find((result) => result.status === 'fulfilled');
    if (!winner || winner.status !== 'fulfilled') throw new Error('Missing created project');
    const rejected = outcomes.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toBeInstanceOf(ProjectRepositoryConflict);
    await hideProject(db, winner.value.id, 1, time);
    await expect(createProject(db, { ...parsed.value, slug: 'hidden-duplicate' }, 'owner', time)).rejects.toMatchObject({ projectId: winner.value.id });
    const english = await createProject(db, { ...parsed.value, lang: 'en' }, 'owner', time);
    expect(english.lang).toBe('en');
    await expect(updateProject(db, english.id, { ...parsed.value, slug: 'changed' }, 1, time)).rejects.toBeInstanceOf(ProjectRepositoryConflict);
    expect((await getAllProjects(db, 'en', true))[0].version).toBe(1);
  });

  it('backfills imported repository keys and preserves other projects after a conflicting edit', async () => {
    const { db, sql } = database();
    const rows = sql.prepare('SELECT repo_url, repo_key FROM projects').all();
    for (const row of rows) expect(row.repo_key).toBe(repositoryUrlKey(row.repo_url as string));
    const parsed = parseProjectInput({ ...base, repoUrl: null });
    if (!parsed.ok) throw new Error(parsed.error);
    const project = await createProject(db, parsed.value, 'owner', time);
    await expect(updateProject(db, project.id, { ...parsed.value, repoUrl: repo.html_url + '.git/' }, 1, time)).rejects.toMatchObject({ projectId: 'project-ember-space' });
    expect((await getAllProjects(db, undefined, true)).find((entry) => entry.id === project.id)?.repoUrl).toBeNull();
    expect(await updateProject(db, project.id, { ...parsed.value, summary: 'Manual introduction' }, 1, time)).toBe(true);
    expect(await updateProject(db, project.id, parsed.value, 1, time)).toBe(false);
  });
});
