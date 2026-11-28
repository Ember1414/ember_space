import { getGitHubSyncStatus, syncGitHub, SyncBusyError } from '../src/lib/github-sync';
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
    try {
      await syncGitHub(env.DB);
      const status = await getGitHubSyncStatus(env.DB);
      console.log(JSON.stringify({ event: 'github_sync_completed', count: status.repositoryCount, error: status.lastError }));
      if (status.lastError) throw new Error(status.lastError);
    } catch (error) {
      if (error instanceof SyncBusyError) {
        console.log(JSON.stringify({ event: 'github_sync_skipped', reason: 'recent_or_running' }));
        return;
      }
      throw error;
    }
  },
} satisfies ExportedHandler<MaintenanceEnv>;
