import type { Lang } from '../i18n/ui';

/** Calendar dates retain their day across server and visitor timezones. */
export function formatDate(value: string | Date | null | undefined, lang: Lang = 'zh'): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: lang === 'zh' ? 'long' : 'short', day: 'numeric', timeZone: 'UTC',
  }).format(date);
}
