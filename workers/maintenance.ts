import { SITE } from '../src/consts';
import { publishScheduledPosts } from '../src/lib/post-workflow';
import { syncSearchIndex } from '../src/lib/search-index';

export default {
  fetch() { return new Response('Not Found', { status: 404 }); },
  async scheduled(controller, env) {
    if (controller.cron === '* * * * *') {
      const now = new Date(controller.scheduledTime);
      const published = await publishScheduledPosts(env.DB, now);
      const indexed = await syncSearchIndex(env.DB, env.SEARCH_DB);
      if (now.getUTCMinutes() === 0) {
        await env.DB.prepare('DELETE FROM post_preview_tokens WHERE expires_at <= ?').bind(now.toISOString()).run();
      }
      if (published) console.log(JSON.stringify({ event: 'scheduled_posts_published', count: published }));
      if (indexed) console.log(JSON.stringify({ event: 'search_posts_indexed', count: indexed }));
      return;
    }
    if (!env.GITHUB_SYNC_SECRET) throw new Error('GITHUB_SYNC_SECRET is not configured.');
    const response = await fetch(new URL('/api/internal/github-sync', SITE.url), {
      method: 'POST', headers: { 'x-ember-sync-token': env.GITHUB_SYNC_SECRET }, redirect: 'manual', signal: AbortSignal.timeout(45000),
    });
    await response.body?.cancel();
    if (response.status === 429) { console.log(JSON.stringify({ event: 'github_sync_skipped', reason: 'recent_or_running' })); return; }
    if (!response.ok) throw new Error(`GitHub sync service returned HTTP ${response.status}.`);
    console.log(JSON.stringify({ event: 'github_sync_completed' }));
  },
} satisfies ExportedHandler<MaintenanceEnv>;
