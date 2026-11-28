import { describe, expect, it } from 'vitest';
import { parseLinkInput } from './links';

const legacy = { title: 'Example', url: 'https://example.com', category: 'favorite', description: 'Useful site' };

describe('link input compatibility and display metadata', () => {
  it('keeps older clients compatible with safe public defaults', () => {
    expect(parseLinkInput(legacy)).toMatchObject({ ok: true, value: {
      iconUrl: null, linkType: 'website', tags: [], visible: true, featured: false, sortOrder: 99, status: 'active',
    } });
  });

  it('normalizes curated metadata and deduplicates tags', () => {
    expect(parseLinkInput({ ...legacy, iconUrl: '/images/icon.webp', tags: [' Astro ', 'Astro', 'Docs'],
      linkType: 'tool', visible: false, featured: true, sortOrder: 0, status: 'archived',
    })).toMatchObject({ ok: true, value: { iconUrl: '/images/icon.webp', tags: ['Astro', 'Docs'],
      linkType: 'tool', visible: false, featured: true, sortOrder: 0, status: 'archived',
    } });
  });

  it('rejects dangerous URLs, malformed metadata and excessive tags', () => {
    for (const iconUrl of ['javascript:alert(1)', '//evil.test/icon', '/\\evil.test/icon', 'relative.png', 123]) {
      expect(parseLinkInput({ ...legacy, iconUrl }).ok).toBe(false);
    }
    for (const value of [{ url: 'javascript:alert(1)' }, { linkType: 'unknown' }, { status: 'unknown' },
      { sortOrder: -1 }, { visible: 'false' }, { featured: 1 }, { tags: Array.from({ length: 9 }, (_, i) => String(i)) },
    ]) expect(parseLinkInput({ ...legacy, ...value }).ok).toBe(false);
  });
});
