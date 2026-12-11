// backend/services/auditService.js — Immutable security & operational audit logging

import db from '../db.js';
import { publishCampusEvent } from './eventBus.js';

const AUDIT_FILE = 'audit_logs.json';
const MAX_AUDIT_RECORDS = 2000;

export async function recordAuditLog({
  actorId = '',
  actorEmail = 'system',
  actorRole = 'system',
  action = '',
  targetType = '',
  targetId = '',
  summary = '',
  meta = null,
}) {
  if (!action) return null;
  const entry = {
    id: db.generateId(),
    action: String(action).trim().slice(0, 80),
    actorId: String(actorId || ''),
    actorEmail: String(actorEmail || 'system').trim().slice(0, 254),
    actorRole: String(actorRole || 'system').trim().slice(0, 40),
    targetType: String(targetType || '').trim().slice(0, 60),
    targetId: String(targetId || '').trim().slice(0, 120),
    summary: String(summary || action).trim().slice(0, 500),
    meta: meta && typeof meta === 'object' ? meta : null,
    createdAt: new Date().toISOString(),
  };

  try {
    await db.mutate(AUDIT_FILE, (records) => {
      records.push(entry);
      if (records.length > MAX_AUDIT_RECORDS) {
        records.splice(0, records.length - MAX_AUDIT_RECORDS);
      }
      return { changed: true, value: entry };
    });
    publishCampusEvent('audit', { record: entry });
    return entry;
  } catch (err) {
    console.warn('Unable to append audit log:', err.message);
    return null;
  }
}

export async function listAuditLogs({ action = '', search = '', limit = 150 } = {}) {
  const logs = await db.read(AUDIT_FILE);
  const cleanAction = String(action || '').trim().toLowerCase();
  const cleanSearch = String(search || '').trim().toLowerCase();
  const parsedLimit = Math.min(500, Math.max(1, Number(limit) || 150));

  return (Array.isArray(logs) ? logs : [])
    .filter((entry) => {
      if (!entry) return false;
      if (cleanAction && String(entry.action || '').toLowerCase() !== cleanAction) return false;
      if (cleanSearch) {
        const hay = [entry.action, entry.actorEmail, entry.actorRole, entry.targetType, entry.targetId, entry.summary]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(cleanSearch)) return false;
      }
      return true;
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, parsedLimit);
}
