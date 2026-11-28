import type { APIRoute } from 'astro';
import { authorizeRead, authorizeWrite, errorResponse, json, POST_JSON_BODY_LIMIT_BYTES, readJsonObject } from '../../../lib/auth/http';
import { canManageProjects } from '../../../lib/auth/policy';
import { createProject, getAllProjects, parseProjectInput, ProjectRepositoryConflict } from '../../../lib/projects';
import { getGitHubCatalog } from '../../../lib/github-sync';
import { projectRepositoryOptions } from '../../../lib/project-repositories';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  const auth = await authorizeRead(context);
  if (auth instanceof Response) return auth;
  if (!canManageProjects(auth.session.user)) return errorResponse(403, '只有所有者可以管理项目。');
  try {
    const [projects, catalog] = await Promise.all([getAllProjects(auth.db, undefined, true), getGitHubCatalog(auth.db)]);
    return json({ projects, repositories: projectRepositoryOptions(projects, catalog.repositories) });
  } catch {
    return errorResponse(500, '项目列表读取失败。');
  }
};

export const POST: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    if (!canManageProjects(auth.session.user)) return errorResponse(403, '只有所有者可以管理项目。');
    const body = await readJsonObject(context.request, POST_JSON_BODY_LIMIT_BYTES);
    if (!body) return errorResponse(400, '请求格式无效。');
    const parsed = parseProjectInput(body);
    if (!parsed.ok) return errorResponse(400, parsed.error);
    const now = new Date().toISOString();
    const project = await createProject(auth.db, parsed.value, auth.session.user.id, now);
    return json({ project }, 201);
  } catch (error) {
    if (error instanceof ProjectRepositoryConflict) return json({ error: error.message, projectId: error.projectId }, 409);
    if (error instanceof Error && /UNIQUE constraint/i.test(error.message)) {
      return errorResponse(409, '相同语言和项目标识已经存在。');
    }
    return errorResponse(500, '项目保存失败，请稍后重试。');
  }
};
