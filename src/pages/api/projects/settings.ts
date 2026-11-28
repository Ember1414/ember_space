import type { APIRoute } from 'astro';
import { authorizeRead, authorizeWrite, errorResponse, json, readJsonObject } from '../../../lib/auth/http';
import { getProjectPageSettings, parseProjectPageSettings } from '../../../lib/project-settings';

export const prerender = false;

export const GET: APIRoute = async (context) => {
  const auth = await authorizeRead(context, 'owner');
  if (auth instanceof Response) return auth;
  try {
    const [zh, en] = await Promise.all([getProjectPageSettings(auth.db, 'zh'), getProjectPageSettings(auth.db, 'en')]);
    return json({ zh, en });
  } catch { return errorResponse(503, '项目页设置暂时无法读取。'); }
};

export const PUT: APIRoute = async (context) => {
  const auth = await authorizeWrite(context, 'owner');
  if (auth instanceof Response) return auth;
  const body = await readJsonObject(context.request);
  if (!body || (body.lang !== 'zh' && body.lang !== 'en')) return errorResponse(400, '语言无效。');
  const settings = parseProjectPageSettings(body);
  if (!settings) return errorResponse(400, '标题最多 100 字，介绍最多 1000 字。');
  try {
    await auth.db.prepare(`INSERT INTO site_content (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(`projects:${body.lang}`, JSON.stringify(settings), new Date().toISOString()).run();
    return json({ settings });
  } catch { return errorResponse(503, '项目页设置保存失败，请稍后重试。'); }
};
