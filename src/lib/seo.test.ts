import { expect, it } from 'vitest';
import { jsonLd } from './seo';

it('prevents article and project text from breaking out of JSON-LD script elements', () => {
  const input = { name: '</script><img src=x onerror=alert(1)>', description: '\u2028line\u2029' };
  const output = jsonLd(input);
  expect(output).not.toContain('<');
  expect(output).not.toContain('\u2028');
  expect(JSON.parse(output)).toEqual(input);
});
