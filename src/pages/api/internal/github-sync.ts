import type { APIRoute } from 'astro';
import { constantTimeEqual } from '../../../lib/auth/crypto';
import { errorResponse, json } from '../../../lib/auth/http';
import { runtimeEnv } from '../../../lib/db';
import { getGitHubSyncStatus, githubSyncFetcher, syncGitHub, SyncBusyError } from '../../../lib/github-sync';

export const prerender = false;

/** Task-scoped machine credential; browser sessions cannot authorize this route. */
export const POST: APIRoute = async (context) => {
  const env = runtimeEnv(context.locals);
  const supplied = context.request.headers.get('x-ember-sync-token') ?? '';
  if (!env.GITHUB_SYNC_SECRET || !supplied || !await constantTimeEqual(supplied, env.GITHUB_SYNC_SECRET)) {
    return errorResponse(401, '同步任务身份验证失败。');
  }
  if (!env.DB) return errorResponse(503, '数据库暂时不可用。');
  try {
    await syncGitHub(env.DB, githubSyncFetcher(env));
    const status = await getGitHubSyncStatus(env.DB);
    return json({ status }, status.lastError ? 503 : 200);
  } catch (error) {
    if (error instanceof SyncBusyError) return errorResponse(429, error.message);
    return errorResponse(503, '同步任务暂时不可用。');
  }
};
