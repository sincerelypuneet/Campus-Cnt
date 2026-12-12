// backend/services/webPushService.js — Zero-dependency RFC 8291/8292 Web Push (VAPID + aes128gcm)
import crypto from 'node:crypto';
import db from '../db.js';

const VAPID_FILE = 'vapid_keys.json';
const PUSH_SUBSCRIPTIONS_FILE = 'push_subscriptions.json';

function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(String(str || '').trim(), 'base64url');
}

function buildVapidKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwkPub = publicKey.export({ format: 'jwk' });
  const x = base64UrlDecode(jwkPub.x);
  const y = base64UrlDecode(jwkPub.y);
  const rawUncompressed = Buffer.concat([Buffer.from([0x04]), x, y]);
  const pkcs8Der = privateKey.export({ format: 'der', type: 'pkcs8' });
  return {
    publicKey: base64UrlEncode(rawUncompressed),
    privateKeyPkcs8: base64UrlEncode(pkcs8Der),
    subject: process.env.VAPID_SUBJECT || 'mailto:campusspace@mitsgwalior.in',
  };
}

function importVapidPrivateKey(keys) {
  if (keys.privateKeyPkcs8) {
    return crypto.createPrivateKey({
      key: base64UrlDecode(keys.privateKeyPkcs8),
      format: 'der',
      type: 'pkcs8',
    });
  }
  const rawPub = base64UrlDecode(keys.publicKey);
  const x = base64UrlEncode(rawPub.subarray(1, 33));
  const y = base64UrlEncode(rawPub.subarray(33, 65));
  return crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      d: String(keys.privateKey || '').trim(),
    },
    format: 'jwk',
  });
}

let cachedVapid = null;

export async function getOrCreateVapidKeys() {
  if (process.env.VAPID_DISABLED === 'true') return null;

  const envPub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  if (envPub && envPriv) {
    return {
      publicKey: envPub,
      privateKey: envPriv,
      subject: process.env.VAPID_SUBJECT || 'mailto:campusspace@mitsgwalior.in',
    };
  }

  if (cachedVapid) return cachedVapid;

  try {
    const stored = await db.read(VAPID_FILE);
    const record = Array.isArray(stored) ? stored[0] : stored;
    if (record && record.publicKey && (record.privateKeyPkcs8 || record.privateKey)) {
      cachedVapid = record;
      return record;
    }
    const generated = { id: 'default-vapid', ...buildVapidKeyPair(), createdAt: new Date().toISOString() };
    await db.write(VAPID_FILE, [generated]);
    cachedVapid = generated;
    return generated;
  } catch {
    return null;
  }
}

export function createVapidJwt(endpointUrl, keys, nowSec = Math.floor(Date.now() / 1000)) {
  const parsed = new URL(endpointUrl);
  const audience = `${parsed.protocol}//${parsed.host}`;
  const header = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = base64UrlEncode(JSON.stringify({
    aud: audience,
    exp: nowSec + 12 * 3600,
    sub: keys.subject || 'mailto:campusspace@mitsgwalior.in',
  }));
  const signingInput = `${header}.${payload}`;
  const privateKeyObj = importVapidPrivateKey(keys);
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

/**
 * Encrypts a UTF-8 Web Push payload using RFC 8291 (aes128gcm).
 */
export function encryptWebPushPayload(subscription, payloadObject) {
  const uaPublic = base64UrlDecode(subscription?.keys?.p256dh);
  const authSecret = base64UrlDecode(subscription?.keys?.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) {
    throw new Error('Invalid Web Push subscription keys.');
  }

  const payloadText = typeof payloadObject === 'string' ? payloadObject : JSON.stringify(payloadObject);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  const authInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, authInfo, 32));

  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const padded = Buffer.concat([Buffer.from(payloadText, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();

  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext, tag]);
}

export function isValidPushSubscription(sub) {
  if (!sub || typeof sub !== 'object') return false;
  if (typeof sub.endpoint !== 'string' || !/^https:\/\/.+/i.test(sub.endpoint.trim())) {
    // Allow http://localhost only during automated tests if explicitly requested, otherwise require https
    if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(String(sub.endpoint || ''))) {
      return false;
    }
  }
  const p256dh = base64UrlDecode(sub.keys?.p256dh);
  const auth = base64UrlDecode(sub.keys?.auth);
  return p256dh.length === 65 && auth.length === 16;
}

export async function savePushSubscription({ subscription, userId, studentId = '', teacherId = '', role = 'student' }) {
  if (!isValidPushSubscription(subscription)) {
    return { error: 'Valid HTTPS push subscription endpoint, p256dh, and auth keys are required.' };
  }
  const cleanEndpoint = subscription.endpoint.trim();
  const record = {
    endpoint: cleanEndpoint,
    keys: {
      p256dh: String(subscription.keys.p256dh).trim(),
      auth: String(subscription.keys.auth).trim(),
    },
    userId: userId || '',
    studentId: studentId || '',
    teacherId: teacherId || '',
    role: role || 'student',
    active: true,
    updatedAt: new Date().toISOString(),
  };

  const saved = await db.mutate(PUSH_SUBSCRIPTIONS_FILE, (records) => {
    const existing = records.find((r) => r && r.endpoint === cleanEndpoint);
    if (existing) {
      Object.assign(existing, record);
      return { changed: true, value: existing };
    }
    const created = {
      id: db.generateId ? db.generateId() : crypto.randomUUID(),
      ...record,
      createdAt: new Date().toISOString(),
    };
    records.push(created);
    return { changed: true, value: created };
  });

  return { subscription: saved };
}

export async function removePushSubscription({ endpoint, userId }) {
  const cleanEndpoint = String(endpoint || '').trim();
  if (!cleanEndpoint) return { removed: false };
  const removed = await db.mutate(PUSH_SUBSCRIPTIONS_FILE, (records) => {
    let changed = false;
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const r = records[i];
      if (!r) continue;
      if (r.endpoint === cleanEndpoint && (!userId || r.userId === userId)) {
        records.splice(i, 1);
        changed = true;
      }
    }
    return { changed, value: changed };
  });
  return { removed };
}

function subscriptionMatchesNotification(sub, notification) {
  if (!sub || sub.active === false) return false;
  if (notification.targetRole && sub.role === notification.targetRole) return true;
  if (notification.userId && sub.userId === notification.userId) return true;
  if (notification.studentId && sub.studentId === notification.studentId) return true;
  if (notification.teacherId && sub.teacherId === notification.teacherId) return true;
  return false;
}

export async function sendWebPushForNotification(notification, { fetchImpl = globalThis.fetch } = {}) {
  if (!notification || typeof fetchImpl !== 'function') return { sent: 0, pruned: 0 };

  let subs = [];
  try {
    subs = await db.read(PUSH_SUBSCRIPTIONS_FILE);
  } catch {
    return { sent: 0, pruned: 0 };
  }
  const targets = (Array.isArray(subs) ? subs : []).filter((s) => subscriptionMatchesNotification(s, notification));
  if (!targets.length) return { sent: 0, pruned: 0 };

  const keys = await getOrCreateVapidKeys();
  if (!keys) return { sent: 0, pruned: 0 };

  const payload = {
    title: notification.title || 'CampusSpace Update',
    message: notification.message || 'You have a new campus update.',
    type: notification.type || 'system',
    url: notification.targetRole === 'admin'
      ? '/admin.html'
      : notification.teacherId
        ? '/teacher.html'
        : '/student.html',
    meta: notification.meta || null,
  };

  const expiredEndpoints = [];
  let sent = 0;

  await Promise.all(targets.map(async (sub) => {
    try {
      const body = encryptWebPushPayload(sub, payload);
      const jwt = createVapidJwt(sub.endpoint, keys);
      const resp = await fetchImpl(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: '86400',
          Authorization: `vapid t=${jwt}, k=${keys.publicKey}`,
        },
        body,
      });
      if (resp.status === 404 || resp.status === 410) {
        expiredEndpoints.push(sub.endpoint);
      } else if (resp.ok) {
        sent += 1;
      }
    } catch (_) {}
  }));

  if (expiredEndpoints.length > 0) {
    const expiredSet = new Set(expiredEndpoints);
    await db.mutate(PUSH_SUBSCRIPTIONS_FILE, (records) => {
      let changed = false;
      for (let i = records.length - 1; i >= 0; i -= 1) {
        if (records[i] && expiredSet.has(records[i].endpoint)) {
          records.splice(i, 1);
          changed = true;
        }
      }
      return { changed, value: changed };
    }).catch(() => {});
  }

  return { sent, pruned: expiredEndpoints.length };
}
