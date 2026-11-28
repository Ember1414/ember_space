/** Contribution snapshots come from maintenance sync; bundled JSON is the first-run fallback. */
import cachedContributions from '../data/github-contributions.json';

export interface ContributionDay {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface ContributionsData {
  total: number;
  /** 按周分列（列 = 一周，行 = 周日至周六）；null 为对齐首周的占位 */
  weeks: (ContributionDay | null)[][];
  firstDate: string;
  lastDate: string;
}

export interface ContributionSnapshot {
  fetchedAt: string;
  total: number;
  days: ContributionDay[];
}

function buildWeeks(days: ContributionDay[]): (ContributionDay | null)[][] {
  if (!days.length) return [];
  const first = new Date(`${days[0].date}T00:00:00Z`);
  const pad = Number.isFinite(first.valueOf()) ? first.getUTCDay() : 0;
  const cells: (ContributionDay | null)[] = [...Array<null>(pad).fill(null), ...days];
  const weeks: (ContributionDay | null)[][] = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  return weeks;
}

export function contributionsFromDays(total: number, days: ContributionDay[]): ContributionsData {
  return {
    total,
    weeks: buildWeeks(days),
    firstDate: days[0]?.date ?? '',
    lastDate: days[days.length - 1]?.date ?? '',
  };
}

/** 运行时回退：Worker 请求使用构建时保存的 JSON 快照，不读取 node:fs。 */
export function getCachedContributions(): ContributionsData | null {
  const cache = cachedContributions as ContributionSnapshot;
  return Array.isArray(cache.days) && cache.days.length > 0 ? contributionsFromDays(cache.total, cache.days) : null;
}

export const bundledContributionsFetchedAt = cachedContributions.fetchedAt;
