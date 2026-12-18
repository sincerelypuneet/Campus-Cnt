// backend/worker.js — Cloudflare Workers entrypoint (Express via cloudflare:node + D1 + Static Assets + Cron)
import { handleAsNodeRequest } from 'cloudflare:node';
import { env as defaultWorkerEnv } from 'cloudflare:workers';
import { app } from './server.js';
import { runWithWorkerContext, setWorkerDefaultEnv } from './runtimeEnv.js';
import { releaseExpiredNoShows } from './services/smartCampusOps.js';
import { recordAuditLog } from './services/auditService.js';

setWorkerDefaultEnv(defaultWorkerEnv);

const WORKER_NODE_PORT = 3000;
app.listen(WORKER_NODE_PORT);

export default {
  async fetch(request, env, ctx) {
    setWorkerDefaultEnv(env);
    return runWithWorkerContext({ env, ctx }, async () => {
      try {
        return await handleAsNodeRequest(WORKER_NODE_PORT, request, env, ctx);
      } catch (err) {
        console.error(JSON.stringify({
          level: 'error',
          event: 'worker.fetch_error',
          method: request.method,
          path: new URL(request.url).pathname,
          error: err instanceof Error ? err.message : String(err),
        }));
        return Response.json({ message: 'Internal server error' }, { status: 500 });
      }
    });
  },

  async scheduled(controller, env, ctx) {
    setWorkerDefaultEnv(env);
    const sweepTask = runWithWorkerContext({ env, ctx }, async () => {
      try {
        const outcome = await releaseExpiredNoShows({ force: false });
        if (outcome.releasedCount > 0) {
          await recordAuditLog({
            actorId: 'system-cron',
            actorEmail: 'cron@campusspace.local',
            actorRole: 'system',
            action: 'no_show.cron_sweep',
            targetType: 'reservations',
            summary: `Cloudflare Cron released ${outcome.releasedCount} no-show reservation(s).`,
          });
        }
        console.log(JSON.stringify({
          level: 'info',
          event: 'cron.no_shows_sweep',
          cron: controller?.cron || null,
          scheduledTime: controller?.scheduledTime || Date.now(),
          releasedCount: outcome.releasedCount || 0,
        }));
      } catch (err) {
        console.error(JSON.stringify({
          level: 'error',
          event: 'cron.no_shows_sweep_error',
          cron: controller?.cron || null,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    });
    ctx.waitUntil(sweepTask);
  },
};
