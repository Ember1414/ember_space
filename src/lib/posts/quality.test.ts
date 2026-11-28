import { expect, it } from 'vitest';
import { postQualityHints } from './quality';

it('checks actual Markdown tokens and excludes example links inside code', () => {
  const post = { title: 'D1 practice', slug: 'd1-practice', description: 'This article explains how to manage content safely with D1.',
    body: '```ts\nconst sample = "[example](http://example.com)";\n```', cover: '', coverAlt: '', translationKey: '', lang: 'zh' };
  expect(postQualityHints(post)).toEqual([]);
  const hints = postQualityHints({ ...post, cover: '/cover.png', body: '```\ncode\n```\n![](https://example.com/image.png)\n[link](http://example.com)' });
  expect(hints).toHaveLength(4);
  expect(hints.join(' ')).toContain('HTTPS');
});
