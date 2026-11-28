import { describe, expect, it, vi } from 'vitest';
import { loadLinkCatalog, loadProjectCatalog } from './public-catalogs';
import type { D1DatabaseLike } from './db';
vi.mock('cloudflare:workers', () => ({ env: {} }));

describe('public catalog availability', () => {
  it('does not turn a missing production binding into an empty or static catalog', async () => {
    expect(await loadProjectCatalog({ ENVIRONMENT: 'production' }, 'zh')).toEqual({ projects: [], unavailable: true });
    expect(await loadLinkCatalog({ CF_PAGES: '1' })).toEqual({ links: [], unavailable: true });
  });
  it('permits the existing Markdown fallback only in local development', async () => {
    expect(await loadProjectCatalog({}, 'en')).toEqual({ projects: null, unavailable: false });
  });
  it('reports query failures without restoring hidden repositories from static content', async () => {
    const DB = { prepare: () => { throw new Error('Unavailable table'); } } as unknown as D1DatabaseLike;
    expect(await loadProjectCatalog({ DB }, 'zh')).toEqual({ projects: [], unavailable: true });
    expect(await loadLinkCatalog({ DB })).toEqual({ links: [], unavailable: true });
  });
});
