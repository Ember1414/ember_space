import type { Repo } from './github';
import { createProjectSlug, type ProjectInput, type ProjectLang, type ProjectRecord } from './projects';
import { repositoryUrlKey } from './repoUrl';

/** Read-only suggestions: opening or cancelling a repository never writes a project. */
export function projectRepositoryOptions(projects: ProjectRecord[], repositories: Repo[]) {
  return repositories.map((repository) => {
    const key = repositoryUrlKey(repository.html_url);
    const projectIds: Partial<Record<ProjectLang, string>> = {};
    const drafts = {} as Record<ProjectLang, ProjectInput>;
    for (const lang of ['zh', 'en'] as const) {
      const existing = projects.find((project) => key && project.lang === lang && repositoryUrlKey(project.repoUrl) === key);
      if (existing) projectIds[lang] = existing.id;
      const baseSlug = createProjectSlug(repository.name);
      let slug = baseSlug;
      for (let suffix = 2; projects.some((project) => project.lang === lang && project.slug === slug); suffix++) {
        slug = `${baseSlug.slice(0, 90).replace(/-+$/, '')}-${suffix}`;
      }
      const pushedYear = new Date(repository.pushed_at).getUTCFullYear();
      drafts[lang] = {
        name: repository.name.slice(0, 120), slug, lang,
        summary: (repository.description ?? '').slice(0, 500),
        body: repository.description || `GitHub: ${repository.html_url}`,
        repoUrl: repository.html_url, demoUrl: repository.homepage || null, docsUrl: null,
        cover: null, coverAlt: null, projectType: '', role: '',
        status: repository.archived ? (lang === 'en' ? 'Archived' : '已归档') : '',
        year: Number.isFinite(pushedYear) ? pushedYear : new Date().getUTCFullYear(),
        tags: [...new Set([repository.language, ...(repository.topics ?? [])].filter((tag): tag is string => Boolean(tag)))].slice(0, 12).map((tag) => tag.slice(0, 40)),
        highlights: [], featured: false, visible: true, sortOrder: 99,
      };
    }
    return { repository, projectIds, drafts };
  });
}
