import { describe, expect, it } from 'vitest';
import { parseExpectedProjectVersion, parseProjectInput } from './projects';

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
