// backend/services/eventBus.js — Server-Sent Events pub/sub bus with serverless watermark fallback
import db from '../db.js';
import { getWorkerEnv, trackBackgroundTask } from '../runtimeEnv.js';

const subscribers = new Set();
let eventVersion = 0;
let lastEventAt = null;
let recentTopics = [];
const isServerlessWatermarkEnabled = () =>
  Boolean(
    process.env.VERCEL ||
      getWorkerEnv() ||
      (process.env.CLOUDFLARE_ACCOUNT_ID &&
        process.env.CLOUDFLARE_D1_DATABASE_ID &&
        process.env.CLOUDFLARE_API_TOKEN)
  );

function writeSseFrame(res, eventName, payload) {
  try {
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch (_) {
    // Closed connection will be pruned on 'close'
  }
}

export function publishCampusEvent(topic, payload = {}) {
  const nowIso = new Date().toISOString();
  eventVersion += 1;
  lastEventAt = nowIso;
  recentTopics = [topic, ...recentTopics.filter((t) => t !== topic)].slice(0, 6);

  if (isServerlessWatermarkEnabled()) {
    trackBackgroundTask(
      db.write('event_sync.json', {
        version: Date.now(),
        lastEventAt: nowIso,
        topics: recentTopics,
      })
    );
  }

  const framePayload = {
    topic,
    timestamp: nowIso,
    version: eventVersion,
    ...payload,
  };

  for (const client of subscribers) {
    if (topic === 'notification' && payload.notification && typeof client.matchesNotification === 'function') {
      if (!client.matchesNotification(payload.notification, client.actor)) {
        continue;
      }
    }
    if (topic === 'audit' && client.actor.role !== 'admin') {
      continue;
    }
    writeSseFrame(client.res, topic, framePayload);
  }
}

export async function readEventSyncState() {
  if (isServerlessWatermarkEnabled()) {
    try {
      const persisted = await db.read('event_sync.json');
      if (persisted && typeof persisted === 'object' && persisted.version) {
        return {
          version: Math.max(Number(persisted.version) || 0, eventVersion),
          lastEventAt: persisted.lastEventAt || lastEventAt,
          topics: Array.isArray(persisted.topics) ? persisted.topics : recentTopics,
          transport: 'polling-fallback',
        };
      }
    } catch (_) {}
  }
  return {
    version: eventVersion,
    lastEventAt,
    topics: [...recentTopics],
    transport: subscribers.size > 0 ? 'sse' : 'memory',
  };
}

export function subscribeEventStream(req, res, actor, matchesNotification = null) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const client = { res, actor, matchesNotification };
  subscribers.add(client);

  writeSseFrame(res, 'connected', {
    role: actor.role,
    userId: actor.userId,
    version: eventVersion,
    connectedAt: new Date().toISOString(),
  });

  const heartbeat = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch (_) {
      clearInterval(heartbeat);
      subscribers.delete(client);
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  req.on('close', () => {
    clearInterval(heartbeat);
    subscribers.delete(client);
  });
}

export function getEventSubscriberCount() {
  return subscribers.size;
}
