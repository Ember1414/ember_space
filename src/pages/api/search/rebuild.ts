import type { APIRoute } from 'astro';
import { authorizeWrite, errorResponse, json } from '../../../lib/auth/http';
import { rebuildSearchIndex, SearchIndexBusyError } from '../../../lib/search-index';

export const prerender = false;
export const POST: APIRoute = async (context) => {
  const auth = await authorizeWrite(context, 'owner');
  if (auth instanceof Response) return auth;
  if (!auth.env.SEARCH_DB) return errorResponse(503, '独立搜索库尚未绑定。');
  try {
    await rebuildSearchIndex(auth.db, auth.env.SEARCH_DB);
    return json({ ok: true });
  } catch (error) {
    return error instanceof SearchIndexBusyError ? errorResponse(409, error.message) : errorResponse(503, '重建索引任务创建失败。');
  }
};
