import { expect, it } from 'vitest';
import { localDateInputValue } from './date';

it('keeps the writer calendar day around local midnight and pads date inputs', () => {
  expect(localDateInputValue(new Date(2026, 10, 29, 0, 30))).toBe('2026-11-29');
  expect(localDateInputValue(new Date(2026, 0, 2, 23, 59))).toBe('2026-01-02');
});
