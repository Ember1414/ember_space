import type { Lang } from '../i18n/ui';

/** Date inputs use the writer's calendar day rather than the UTC day. */
export function localDateInputValue(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Calendar dates retain their day across server and visitor timezones. */
export function formatDate(value: string | Date | null | undefined, lang: Lang = 'zh'): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: lang === 'zh' ? 'long' : 'short', day: 'numeric', timeZone: 'UTC',
  }).format(date);
}
