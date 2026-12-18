// backend/services/securityLimits.js — Persistent login lockouts & distributed rate-limiting
import db from '../db.js';

const SECURITY_LIMITS_FILE = 'security_limits.json';
const MAX_CONSECUTIVE_LOGIN_FAILS = 8;
const LOGIN_FAIL_LOCK_MS = 60_000;

const memoryBuckets = new Map();

function pruneMemoryBuckets(now) {
  if (memoryBuckets.size <= 2000) return;
  for (const [k, v] of memoryBuckets) {
    if (!v || now >= v.resetAt) memoryBuckets.delete(k);
  }
}

async function readStore() {
  try {
    const raw = await db.read(SECURITY_LIMITS_FILE);
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export async function checkAccountLoginLock(cleanEmail, now = Date.now()) {
  const key = `acct:${cleanEmail}`;
  const mem = memoryBuckets.get(key);
  if (mem) {
    if (now >= mem.resetAt) {
      memoryBuckets.delete(key);
    } else if (mem.count >= MAX_CONSECUTIVE_LOGIN_FAILS) {
      return Math.max(1, Math.ceil((mem.resetAt - now) / 1000));
    }
  }

  const rows = await readStore();
  const entry = rows.find((r) => r && r.id === key);
  if (!entry) return null;
  if (now >= Number(entry.resetAt || 0)) {
    await clearAccountLoginLock(cleanEmail);
    return null;
  }
  memoryBuckets.set(key, { count: Number(entry.count || 0), resetAt: Number(entry.resetAt) });
  if (Number(entry.count || 0) >= MAX_CONSECUTIVE_LOGIN_FAILS) {
    return Math.max(1, Math.ceil((Number(entry.resetAt) - now) / 1000));
  }
  return null;
}

export async function recordFailedLoginAttempt(cleanEmail, now = Date.now()) {
  const key = `acct:${cleanEmail}`;
  let outcomeCount = 1;
  let resetAt = now + LOGIN_FAIL_LOCK_MS;

  try {
    await db.mutate(SECURITY_LIMITS_FILE, (records) => {
      const expiredCutoff = now;
      for (let i = records.length - 1; i >= 0; i -= 1) {
        if (!records[i] || Number(records[i].resetAt || 0) <= expiredCutoff) {
          records.splice(i, 1);
        }
      }
      const existing = records.find((r) => r && r.id === key);
      if (!existing || now >= Number(existing.resetAt || 0)) {
        const nextRec = { id: key, kind: 'account_lock', count: 1, resetAt: now + LOGIN_FAIL_LOCK_MS };
        if (existing) {
          existing.count = 1;
          existing.resetAt = nextRec.resetAt;
        } else {
          records.push(nextRec);
        }
        outcomeCount = 1;
        resetAt = nextRec.resetAt;
      } else {
        existing.count = Number(existing.count || 0) + 1;
        existing.resetAt = now + LOGIN_FAIL_LOCK_MS;
        outcomeCount = existing.count;
        resetAt = existing.resetAt;
      }
      return { changed: true, value: outcomeCount };
    });
  } catch {
    const cur = memoryBuckets.get(key);
    outcomeCount = !cur || now >= cur.resetAt ? 1 : cur.count + 1;
    resetAt = now + LOGIN_FAIL_LOCK_MS;
  }

  memoryBuckets.set(key, { count: outcomeCount, resetAt });
  pruneMemoryBuckets(now);
  return {
    count: outcomeCount,
    justLocked: outcomeCount === MAX_CONSECUTIVE_LOGIN_FAILS,
    lockedSeconds: outcomeCount >= MAX_CONSECUTIVE_LOGIN_FAILS
      ? Math.max(1, Math.ceil((resetAt - now) / 1000))
      : 0,
  };
}

export async function clearAccountLoginLock(cleanEmail) {
  const key = `acct:${cleanEmail}`;
  memoryBuckets.delete(key);
  try {
    await db.mutate(SECURITY_LIMITS_FILE, (records) => {
      const idx = records.findIndex((r) => r && r.id === key);
      if (idx === -1) return { changed: false, value: false };
      records.splice(idx, 1);
      return { changed: true, value: true };
    });
  } catch (_) {}
}

/**
 * Sliding-window rate limiter with Cloudflare D1 SQL support when configured
 * and persistent/in-memory fallback for local & single-node environments.
 */
export function createRateLimiter({
  bucket = 'api',
  windowMs = 60_000,
  max = 60,
  message = 'Too many requests. Please wait a moment and try again.',
  persist = false,
} = {}) {
  return async (req, res, next) => {
    const now = Date.now();
    const ip = String(req.headers['cf-connecting-ip'] || req.ip || req.socket?.remoteAddress || 'unknown').trim();
    const key = `rl:${bucket}:${ip}:${req.path}`;

    const rpcResult = await db.rpc('consume_rate_limit', {
      p_bucket_key: key,
      p_window_ms: windowMs,
      p_max: max,
    });
    if (rpcResult.ok && rpcResult.data && typeof rpcResult.data === 'object') {
      if (rpcResult.data.allowed === false) {
        res.set('Retry-After', String(Math.max(1, Number(rpcResult.data.retry_after_seconds || 1))));
        return res.status(429).json({ message });
      }
      return next();
    }

    if (persist) {
      try {
        const result = await db.mutate(SECURITY_LIMITS_FILE, (records) => {
          for (let i = records.length - 1; i >= 0; i -= 1) {
            if (!records[i] || Number(records[i].resetAt || 0) <= now) {
              records.splice(i, 1);
            }
          }
          let entry = records.find((r) => r && r.id === key);
          if (!entry || now >= Number(entry.resetAt || 0)) {
            entry = { id: key, kind: 'rate_limit', count: 1, resetAt: now + windowMs };
            records.push(entry);
            return { changed: true, value: { allowed: true, retryAfter: 0 } };
          }
          entry.count = Number(entry.count || 0) + 1;
          return {
            changed: true,
            value: {
              allowed: entry.count <= max,
              retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
            },
          };
        });
        if (!result.allowed) {
          res.set('Retry-After', String(result.retryAfter));
          return res.status(429).json({ message });
        }
        return next();
      } catch (_) {}
    }

    const entry = memoryBuckets.get(key);
    if (!entry || now >= entry.resetAt) {
      memoryBuckets.set(key, { count: 1, resetAt: now + windowMs });
      pruneMemoryBuckets(now);
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).json({ message });
    }
    return next();
  };
}
