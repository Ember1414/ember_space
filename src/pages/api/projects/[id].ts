import type { APIRoute } from 'astro';
import {
  authorizeWrite,
  errorResponse,
  json,
  POST_JSON_BODY_LIMIT_BYTES,
  readJsonObject,
} from '../../../lib/auth/http';
import { canManageProjects } from '../../../lib/auth/policy';
import {
  getProjectById,
  hideProject,
  parseExpectedProjectVersion,
  parseProjectInput,
  updateProject,
  ProjectRepositoryConflict,
} from '../../../lib/projects';

export const prerender = false;

export const PATCH: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    if (!canManageProjects(auth.session.user)) return errorResponse(403, '只有所有者可以管理项目。');
    const id = context.params.id ?? '';
    const existing = await getProjectById(auth.db, id);
    if (!existing) return errorResponse(404, '项目不存在。');
    const body = await readJsonObject(context.request, POST_JSON_BODY_LIMIT_BYTES);
    if (!body) return errorResponse(400, '请求格式无效。');
    const expectedVersion = parseExpectedProjectVersion(body.expectedVersion);
    if (!expectedVersion.ok) return errorResponse(409, expectedVersion.error);
    const parsed = parseProjectInput({ ...existing, ...body });
    if (!parsed.ok) return errorResponse(400, parsed.error);
    const updated = await updateProject(auth.db, id, parsed.value, expectedVersion.value, new Date().toISOString());
    if (!updated) return errorResponse(409, '项目已经被其他窗口修改，请刷新后重试。');
    const project = await getProjectById(auth.db, id);
    return project ? json({ project }) : errorResponse(500, '项目保存后读取失败。');
  } catch (error) {
    if (error instanceof ProjectRepositoryConflict) return json({ error: error.message, projectId: error.projectId }, 409);
    if (error instanceof Error && /UNIQUE constraint/i.test(error.message)) {
      return errorResponse(409, '相同语言和项目标识已经存在。');
    }
    return errorResponse(500, '项目保存失败，请稍后重试。');
  }
};

export const DELETE: APIRoute = async (context) => {
  try {
    const auth = await authorizeWrite(context);
    if (auth instanceof Response) return auth;
    if (!canManageProjects(auth.session.user)) return errorResponse(403, '只有所有者可以管理项目。');
    const id = context.params.id ?? '';
    const body = await readJsonObject(context.request, POST_JSON_BODY_LIMIT_BYTES);
    if (!body) return errorResponse(400, '请求格式无效。');
    const expectedVersion = parseExpectedProjectVersion(body.expectedVersion);
    if (!expectedVersion.ok) return errorResponse(409, expectedVersion.error);
    const existing = await getProjectById(auth.db, id);
    if (!existing) return errorResponse(404, '项目不存在。');
    const hidden = await hideProject(auth.db, id, expectedVersion.value, new Date().toISOString());
    if (!hidden) return errorResponse(409, '项目已经被其他窗口修改，请刷新后重试。');
    return json({ ok: true });
  } catch {
    return errorResponse(500, '项目隐藏失败，请稍后重试。');
  }
};
