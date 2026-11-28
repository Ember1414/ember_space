import { getGitHubSyncStatus, syncGitHub, SyncBusyError } from '../src/lib/github-sync';

export default {
  async scheduled(_controller, env) {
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
