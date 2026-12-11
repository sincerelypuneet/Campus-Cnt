// backend/services/eventBus.js — Lightweight Server-Sent Events pub/sub bus

const subscribers = new Set();

function writeSseFrame(res, eventName, payload) {
  try {
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch (_) {
    // Closed connection will be pruned on 'close'
  }
}

export function publishCampusEvent(topic, payload = {}) {
  const framePayload = {
    topic,
    timestamp: new Date().toISOString(),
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
