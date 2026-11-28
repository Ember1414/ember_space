import { allowsStaticPostFallback, type RuntimeEnv } from './db';
import { getAllProjects, type ProjectLang, type ProjectRecord } from './projects';
import { getAllLinks, type LinkRecord } from './links';

/** Resolve failures in the route, before the HTTP response status is committed. */
export async function loadProjectCatalog(env: RuntimeEnv, lang: ProjectLang): Promise<{ projects: ProjectRecord[] | null; unavailable: boolean }> {
  if (!env.DB) return { projects: allowsStaticPostFallback(env) ? null : [], unavailable: !allowsStaticPostFallback(env) };
  try { return { projects: await getAllProjects(env.DB, lang, true), unavailable: false }; }
  catch { return { projects: [], unavailable: true }; }
}

export async function loadLinkCatalog(env: RuntimeEnv): Promise<{ links: LinkRecord[]; unavailable: boolean }> {
  if (!env.DB) return { links: [], unavailable: !allowsStaticPostFallback(env) };
  try { return { links: await getAllLinks(env.DB, true), unavailable: false }; }
  catch { return { links: [], unavailable: true }; }
}
