import cachedRepositories from '../data/github-repos.json';
import { formatDate } from './date';
import type { Lang } from '../i18n/ui';

export { repositoryUrlKey } from './repoUrl';

export interface Repo {
  name: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  html_url: string;
  homepage: string | null;
  fork: boolean;
  pushed_at: string;
  forks_count?: number;
  archived?: boolean;
  topics?: string[];
  latest_release?: { tag: string; url: string; publishedAt: string | null } | null;
}

export function formatRepositoryDate(value: string | null | undefined, lang?: Lang): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return null;
  if (lang) return formatDate(date, lang);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}.${month}.${day}`;
}

export function sortRepositoriesByPushDate(repositories: readonly Repo[]): Repo[] {
  return [...repositories].sort((left, right) => {
    const difference = Date.parse(right.pushed_at) - Date.parse(left.pushed_at);
    return Number.isFinite(difference) && difference !== 0
      ? difference
      : left.name.localeCompare(right.name, 'en');
  });
}

/** 运行时回退：Cloudflare Worker 请求不能依赖构建期的 node:fs 缓存读取。 */
export function getCachedGitHubRepos(): Repo[] {
  return sortRepositoriesByPushDate(cachedRepositories as Repo[]);
}
