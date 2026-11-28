import { SITE } from '../consts';
import type { Lang } from '../i18n/ui';
import type { ProjectRecord } from './projects';

export function jsonLd(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

export function siteSchema(site: URL, lang: Lang) {
  return [
    { '@type': 'WebSite', '@id': new URL('/#website', site).href, url: site.href, name: SITE.title, inLanguage: lang === 'zh' ? 'zh-CN' : 'en' },
    { '@type': 'Person', '@id': new URL('/#person', site).href, name: SITE.author, url: new URL('/about/', site).href, sameAs: [SITE.social.github] },
  ];
}

export function projectSchema(project: ProjectRecord, site: URL) {
  return { '@type': project.repoUrl ? 'SoftwareSourceCode' : 'CreativeWork',
    name: project.name, description: project.summary, inLanguage: project.lang === 'zh' ? 'zh-CN' : 'en',
    url: new URL(`${project.lang === 'en' ? '/en' : ''}/projects/${project.slug}/`, site).href,
    ...(project.repoUrl ? { codeRepository: project.repoUrl } : {}),
    ...(project.demoUrl ? { sameAs: project.demoUrl } : {}),
    ...(project.cover ? { image: new URL(project.cover, site).href } : {}),
    keywords: project.tags.join(', '), author: { '@id': new URL('/#person', site).href },
  };
}
