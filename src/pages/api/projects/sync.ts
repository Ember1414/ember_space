import type { APIRoute } from 'astro';
import { authorizeRead, authorizeWrite, errorResponse, json } from '../../../lib/auth/http';
import { getGitHubSyncStatus, githubSyncFetcher, syncGitHub, SyncBusyError } from '../../../lib/github-sync';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  const auth = await authorizeRead(context, 'owner');
  if (auth instanceof Response) return auth;
  try { return json({ status: await getGitHubSyncStatus(auth.db) }); }
  catch { return errorResponse(503, '同步状态暂时不可用，请确认数据库迁移已完成。'); }
};

export const POST: APIRoute = async (context) => {
  const auth = await authorizeWrite(context, 'owner');
  if (auth instanceof Response) return auth;
  try {
    await syncGitHub(auth.db, githubSyncFetcher(auth.env));
    return json({ status: await getGitHubSyncStatus(auth.db) });
  } catch (error) {
    if (error instanceof SyncBusyError) return errorResponse(429, error.message);
    return errorResponse(503, '同步服务暂时不可用，请稍后重试。');
  }
};
