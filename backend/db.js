// backend/db.js

import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { getEnvVar, getWorkerEnv } from './runtimeEnv.js';

const moduleDir = import.meta.url && import.meta.url.startsWith('file:')
  ? path.dirname(fileURLToPath(import.meta.url))
  : process.cwd();
const bundledDataDir = path.resolve(moduleDir, 'data');
const pendingWrites = new Map(); // fileName -> promise chain
const seededDirs = new Map(); // dirPath -> promise

const SQL_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export const RELATIONAL_TABLE_MAP = {
  'users.json': 'campus_users',
  'students.json': 'campus_students',
  'teachers.json': 'campus_teachers',
  'classrooms.json': 'campus_classrooms',
  'laboratories.json': 'campus_laboratories',
  'timetable.json': 'campus_timetable',
  'timetable_overrides.json': 'campus_timetable_overrides',
  'classroom_reservations.json': 'campus_classroom_reservations',
  'lab_bookings.json': 'campus_lab_bookings',
  'maintenance.json': 'campus_maintenance',
  'notifications.json': 'campus_notifications',
  'push_subscriptions.json': 'campus_push_subscriptions',
  'audit_logs.json': 'campus_audit_logs',
};

const RELATIONAL_FILTER_COLUMNS = {
  'users.json': { role: 'role', email: 'email', studentId: 'student_id', teacherId: 'teacher_id', active: 'active' },
  'students.json': { email: 'email', studentId: 'student_id', department: 'department', program: 'program', semester: 'semester', active: 'active' },
  'teachers.json': { email: 'email', departmentId: 'department_id', active: 'active' },
  'classrooms.json': { roomNumber: 'room_number', building: 'building', floor: 'floor', active: 'active' },
  'laboratories.json': { name: 'name', category: 'category', building: 'building', active: 'active' },
  'timetable.json': { day: 'day', teacherId: 'teacher_id', classroomId: 'classroom_id', active: 'active' },
  'timetable_overrides.json': { classroomId: 'classroom_id', teacherId: 'teacher_id', mode: 'mode', active: 'active' },
  'classroom_reservations.json': { classroomId: 'classroom_id', studentId: 'student_id', date: 'date', status: 'status', active: 'active' },
  'lab_bookings.json': { labId: 'lab_id', computerId: 'computer_id', userId: 'user_id', date: 'date', status: 'status', active: 'active' },
  'maintenance.json': { type: 'type', labId: 'lab_id', classroomId: 'classroom_id', date: 'date', status: 'status', active: 'active' },
  'notifications.json': { userId: 'user_id', targetRole: 'target_role', read: 'read' },
  'push_subscriptions.json': { userId: 'user_id', role: 'role', active: 'active' },
  'audit_logs.json': { actorId: 'actor_id', action: 'action' },
};

function getCollectionTableName() {
  const configured = getEnvVar('CLOUDFLARE_D1_COLLECTION_TABLE').trim() || 'campusspace_collections';
  return SQL_IDENTIFIER_RE.test(configured) ? configured : 'campusspace_collections';
}

function resolveDataDir() {
  const configured = getEnvVar('CAMPUS_DATA_DIR').trim();
  if (configured) return path.resolve(configured);
  return process.env.VERCEL ? path.join('/tmp', 'campusspace-data') : bundledDataDir;
}

function getCloudflareD1Config() {
  const workerEnv = getWorkerEnv();
  const binding = workerEnv && workerEnv.DB && typeof workerEnv.DB.prepare === 'function' ? workerEnv.DB : null;
  const storageMode = getEnvVar('CLOUDFLARE_STORAGE_MODE').trim().toLowerCase() === 'relational'
    ? 'relational'
    : 'collections';
  if (binding) {
    return { binding, storageMode };
  }
  const accountId = getEnvVar('CLOUDFLARE_ACCOUNT_ID').trim();
  const databaseId = getEnvVar('CLOUDFLARE_D1_DATABASE_ID').trim();
  const apiToken = getEnvVar('CLOUDFLARE_API_TOKEN').trim();
  if (!accountId || !databaseId || !apiToken) return null;
  return { accountId, databaseId, apiToken, storageMode };
}

function getStorageInfo() {
  const d1 = getCloudflareD1Config();
  if (d1) {
    const via = d1.binding ? 'worker-binding' : 'rest-api';
    const baseLabel = d1.binding ? 'Cloudflare D1 Binding' : 'Cloudflare D1';
    return {
      mode: 'cloudflare-d1',
      via,
      storageMode: d1.storageMode,
      persistent: true,
      label: d1.storageMode === 'relational'
        ? `${baseLabel} (Relational)`
        : baseLabel,
      table: getCollectionTableName(),
    };
  }
  if (getWorkerEnv()) {
    return {
      mode: 'worker-unconfigured',
      persistent: false,
      label: 'Cloudflare Worker (D1 binding DB not configured)',
    };
  }
  if (process.env.VERCEL) {
    return {
      mode: 'vercel-tmp-json',
      persistent: false,
      label: 'Vercel /tmp JSON (ephemeral across cold starts)',
    };
  }
  return {
    mode: 'local-json',
    persistent: true,
    label: 'Local filesystem JSON',
  };
}

function defaultValueFor(fileName) {
  return fileName === 'settings.json' ? {} : [];
}

function parseJsonValue(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }
  return raw;
}

async function readBundledSeed(fileName) {
  try {
    const raw = await fs.readFile(path.join(bundledDataDir, fileName), 'utf8');
    return JSON.parse(raw);
  } catch {
    return defaultValueFor(fileName);
  }
}

async function d1Query(config, sql, params = []) {
  const boundParams = (Array.isArray(params) ? params : []).map((v) => (v === undefined ? null : v));
  if (config.binding) {
    const stmt = config.binding.prepare(sql);
    const bound = boundParams.length > 0 ? stmt.bind(...boundParams) : stmt;
    const returnsRows = /^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
    const out = returnsRows ? await bound.all() : await bound.run();
    if (out && out.success === false) {
      throw new Error(`Cloudflare D1 storage error: ${out.error || 'Statement failed'}`);
    }
    return {
      results: Array.isArray(out?.results) ? out.results : [],
      meta: out?.meta || {},
    };
  }

  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/d1/database/${encodeURIComponent(config.databaseId)}/query`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sql, params: boundParams }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Cloudflare D1 storage error (${response.status}): ${text || response.statusText}`);
  }
  const payload = await response.json().catch(() => null);
  if (!payload || payload.success === false) {
    const msg = payload?.errors?.[0]?.message || 'Cloudflare D1 query failed';
    throw new Error(`Cloudflare D1 storage error: ${msg}`);
  }
  const first = Array.isArray(payload.result) ? payload.result[0] : payload.result;
  if (first && first.success === false) {
    throw new Error(`Cloudflare D1 storage error: ${first.error || 'Statement failed'}`);
  }
  return {
    results: Array.isArray(first?.results) ? first.results : [],
    meta: first?.meta || {},
  };
}

async function readFromD1(config, fileName) {
  const table = getCollectionTableName();
  const { results } = await d1Query(
    config,
    `SELECT records FROM ${table} WHERE collection_name = ? LIMIT 1`,
    [fileName]
  );
  if (results.length > 0 && results[0]?.records !== undefined) {
    return parseJsonValue(results[0].records, defaultValueFor(fileName));
  }
  const initial = await readBundledSeed(fileName);
  await writeToD1(config, fileName, initial);
  return initial;
}

async function writeToD1(config, fileName, data) {
  const table = getCollectionTableName();
  await d1Query(
    config,
    `INSERT INTO ${table} (collection_name, records, updated_at) VALUES (?, ?, ?) ON CONFLICT(collection_name) DO UPDATE SET records = excluded.records, updated_at = excluded.updated_at`,
    [fileName, JSON.stringify(data), new Date().toISOString()]
  );
}

function getRelationalTable(config, fileName) {
  if (!config || config.storageMode !== 'relational') return null;
  return RELATIONAL_TABLE_MAP[fileName] || null;
}

function asIsoOrNow(value) {
  if (typeof value === 'string' && value.trim()) {
    const t = Date.parse(value);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }
  return new Date().toISOString();
}

export function toRelationalRow(fileName, record) {
  const id = String(record?.id || generateId());
  const normalized = record?.id ? record : { ...record, id };
  const base = {
    id,
    created_at: asIsoOrNow(normalized.createdAt),
    updated_at: new Date().toISOString(),
    data: JSON.stringify(normalized),
  };

  switch (fileName) {
    case 'users.json':
      return {
        ...base,
        email: normalized.email || null,
        role: normalized.role || null,
        student_id: normalized.studentId || null,
        teacher_id: normalized.teacherId || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'students.json':
      return {
        ...base,
        email: normalized.email || null,
        student_id: normalized.studentId || null,
        department: normalized.department || null,
        program: normalized.program || null,
        semester: normalized.semester || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'teachers.json':
      return {
        ...base,
        email: normalized.email || null,
        department_id: normalized.departmentId || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'classrooms.json':
      return {
        ...base,
        room_number: normalized.roomNumber || normalized.name || null,
        building: normalized.building || null,
        floor: normalized.floor !== undefined && normalized.floor !== null ? String(normalized.floor) : null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'laboratories.json':
      return {
        ...base,
        name: normalized.name || null,
        category: normalized.category || null,
        building: normalized.building || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'timetable.json':
      return {
        ...base,
        day: normalized.day || null,
        teacher_id: normalized.teacherId || null,
        classroom_id: normalized.classroomId || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'classroom_reservations.json':
      return {
        ...base,
        classroom_id: normalized.classroomId || null,
        student_id: normalized.studentId || null,
        date: normalized.date || null,
        status: normalized.status || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'lab_bookings.json':
      return {
        ...base,
        lab_id: normalized.labId || null,
        computer_id: normalized.computerId || null,
        user_id: normalized.userId || normalized.studentId || null,
        date: normalized.date || null,
        status: normalized.status || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'maintenance.json':
      return {
        ...base,
        type: normalized.type || null,
        lab_id: normalized.labId || null,
        classroom_id: normalized.classroomId || null,
        date: normalized.date || normalized.startDate || null,
        status: normalized.status || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'notifications.json':
      return {
        ...base,
        user_id: normalized.userId || null,
        target_role: normalized.targetRole || null,
        read: normalized.read ? 1 : 0,
      };
    case 'timetable_overrides.json':
      return {
        ...base,
        classroom_id: normalized.classroomId || null,
        teacher_id: normalized.teacherId || null,
        start_date: normalized.startDate || normalized.date || null,
        end_date: normalized.endDate || normalized.date || null,
        mode: normalized.mode || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'push_subscriptions.json':
      return {
        ...base,
        user_id: normalized.userId || null,
        role: normalized.role || null,
        endpoint: normalized.endpoint || null,
        active: normalized.active !== false ? 1 : 0,
      };
    case 'audit_logs.json':
      return {
        ...base,
        actor_id: normalized.actorId || null,
        action: normalized.action || null,
      };
    default:
      return base;
  }
}

async function readAllRelational(config, tableName, selectCols = 'data', whereSql = '', whereParams = []) {
  const safeCols = selectCols === 'id' ? 'id' : 'data';
  const whereClause = whereSql ? ` WHERE ${whereSql}` : '';
  const pageSize = 1000;
  let offset = 0;
  const allRows = [];

  while (true) {
    const { results: chunk } = await d1Query(
      config,
      `SELECT ${safeCols} FROM ${tableName}${whereClause} ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
      [...whereParams, pageSize, offset]
    );
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    allRows.push(...chunk);
    if (chunk.length < pageSize) break;
    offset += pageSize;
  }

  return safeCols === 'data'
    ? allRows.map((row) => (row && row.data !== undefined ? parseJsonValue(row.data, row) : row))
    : allRows;
}

async function upsertRelationalRows(config, tableName, fileName, records) {
  const rows = (Array.isArray(records) ? records : []).map((r) => toRelationalRow(fileName, r));
  if (rows.length === 0) return;

  const cols = Object.keys(rows[0]);
  const updateCols = cols.filter((c) => c !== 'id' && c !== 'created_at');
  // Respect Cloudflare D1's 100 bound-parameter limit per SQL query
  const maxRowsPerStmt = Math.max(1, Math.floor(90 / cols.length));
  const rowPlaceholders = `(${cols.map(() => '?').join(', ')})`;
  const updateSql = updateCols.map((c) => `${c} = excluded.${c}`).join(', ');

  for (let i = 0; i < rows.length; i += maxRowsPerStmt) {
    const batch = rows.slice(i, i + maxRowsPerStmt);
    const valuesSql = batch.map(() => rowPlaceholders).join(', ');
    const params = batch.flatMap((row) => cols.map((c) => row[c]));
    await d1Query(
      config,
      `INSERT INTO ${tableName} (${cols.join(', ')}) VALUES ${valuesSql} ON CONFLICT(id) DO UPDATE SET ${updateSql}`,
      params
    );
  }
}

async function deleteRelationalIds(config, tableName, ids) {
  const uniqueIds = Array.from(new Set((Array.isArray(ids) ? ids : []).filter(Boolean)));
  for (let i = 0; i < uniqueIds.length; i += 500) {
    const slice = uniqueIds.slice(i, i + 500);
    await d1Query(
      config,
      `DELETE FROM ${tableName} WHERE id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(slice)]
    );
  }
}

async function writeFullRelational(config, tableName, fileName, records) {
  const list = Array.isArray(records) ? records : [];
  if (list.length === 0) {
    await d1Query(config, `DELETE FROM ${tableName}`);
    return;
  }
  await upsertRelationalRows(config, tableName, fileName, list);
  const existingRows = await readAllRelational(config, tableName, 'id');
  const keepIds = new Set(list.map((r) => r?.id).filter(Boolean));
  const staleIds = existingRows.map((r) => r?.id).filter((id) => id && !keepIds.has(id));
  if (staleIds.length > 0) {
    await deleteRelationalIds(config, tableName, staleIds);
  }
}

async function ensureStore() {
  if (getCloudflareD1Config()) return;
  const activeDir = resolveDataDir();
  if (seededDirs.has(activeDir)) return seededDirs.get(activeDir);

  const p = (async () => {
    await fs.mkdir(activeDir, { recursive: true });
    if (activeDir === bundledDataDir) return;
    let seedFiles = [];
    try {
      seedFiles = (await fs.readdir(bundledDataDir)).filter((name) => name.endsWith('.json'));
    } catch (_) {
      return;
    }
    await Promise.all(seedFiles.map(async (fileName) => {
      const dest = path.join(activeDir, fileName);
      try {
        await fs.access(dest);
      } catch {
        await fs.copyFile(path.join(bundledDataDir, fileName), dest);
      }
    }));
  })();

  seededDirs.set(activeDir, p);
  return p;
}

/** Utility: Resolve a safe file path within the data directory */
function resolveFile(fileName) {
  const activeDir = resolveDataDir();
  const fullPath = path.resolve(activeDir, fileName);
  const rel = path.relative(activeDir, fullPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Attempt to access file outside data directory');
  }
  return fullPath;
}

/** Load JSON, handling corrupted files or Cloudflare D1 storage */
async function read(fileName) {
  const d1 = getCloudflareD1Config();
  if (d1) {
    const tableName = getRelationalTable(d1, fileName);
    if (tableName) return readAllRelational(d1, tableName);
    return readFromD1(d1, fileName);
  }
  await ensureStore();
  const filePath = resolveFile(fileName);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') {
      const defaultData = defaultValueFor(fileName);
      await write(fileName, defaultData);
      return defaultData;
    }
    console.warn(`Corrupted JSON in ${fileName}: ${err.message}. Backing up and resetting.`);
    const backupPath = `${filePath}.bak`;
    await fs.copyFile(filePath, backupPath);
    const defaultData = defaultValueFor(fileName);
    await write(fileName, defaultData);
    return defaultData;
  }
}

/** Atomic write with backup or Cloudflare D1 upsert */
async function write(fileName, data) {
  const d1 = getCloudflareD1Config();
  if (d1) {
    const tableName = getRelationalTable(d1, fileName);
    if (tableName) {
      await writeFullRelational(d1, tableName, fileName, data);
      return;
    }
    await writeToD1(d1, fileName, data);
    return;
  }
  await ensureStore();
  const filePath = resolveFile(fileName);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  const backupPath = `${filePath}.bak`;

  const json = JSON.stringify(data, null, 2);
  try {
    await fs.access(filePath);
    await fs.copyFile(filePath, backupPath);
  } catch (_) {}

  await fs.writeFile(tmpPath, json, 'utf8');
  const transientCodes = new Set(['EXDEV', 'EPERM', 'EACCES', 'EBUSY']);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (err) {
      if (!transientCodes.has(err.code)) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      } else {
        await fs.copyFile(tmpPath, filePath);
        await fs.unlink(tmpPath).catch(() => {});
      }
    }
  }
}

/** Queue write operations per file to avoid race conditions */
function queueWrite(fileName, operation) {
  const current = pendingWrites.get(fileName) || Promise.resolve();
  const next = current.then(operation).catch(err => {
    console.error(`Error processing write for ${fileName}:`, err);
    throw err;
  });
  pendingWrites.set(fileName, next);
  return next;
}

/** Generate a UUID v4 */
function generateId() {
  return randomUUID();
}

/** Add a new record */
async function add(fileName, record) {
  const id = record?.id || generateId();
  const newRecord = { id, ...record };
  const d1 = getCloudflareD1Config();
  const tableName = getRelationalTable(d1, fileName);
  if (d1 && tableName) {
    return queueWrite(fileName, async () => {
      await upsertRelationalRows(d1, tableName, fileName, [newRecord]);
      return newRecord;
    });
  }
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    data.push(newRecord);
    await write(fileName, data);
    return newRecord;
  });
}

async function addIf(fileName, record, conflictsWith) {
  const newRecord = { id: record?.id || generateId(), ...record };
  const d1 = getCloudflareD1Config();
  const tableName = getRelationalTable(d1, fileName);
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    const conflict = data.find(conflictsWith);
    if (conflict) return { inserted: false, conflict };
    if (d1 && tableName) {
      await upsertRelationalRows(d1, tableName, fileName, [newRecord]);
      return { inserted: true, record: newRecord };
    }
    data.push(newRecord);
    await write(fileName, data);
    return { inserted: true, record: newRecord };
  });
}

async function mutate(fileName, operation) {
  const d1 = getCloudflareD1Config();
  const tableName = getRelationalTable(d1, fileName);
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    if (d1 && tableName) {
      const beforeById = new Map(data.map((r) => [r?.id, JSON.stringify(r)]));
      const outcome = operation(data);
      if (outcome.changed) {
        const afterIds = new Set(data.map((r) => r?.id).filter(Boolean));
        const changedRecords = data.filter((r) => {
          if (!r || !r.id) return false;
          return beforeById.get(r.id) !== JSON.stringify(r);
        });
        const removedIds = Array.from(beforeById.keys()).filter((id) => id && !afterIds.has(id));
        if (changedRecords.length > 0) {
          await upsertRelationalRows(d1, tableName, fileName, changedRecords);
        }
        if (removedIds.length > 0) {
          await deleteRelationalIds(d1, tableName, removedIds);
        }
      }
      return outcome.value;
    }
    const outcome = operation(data);
    if (outcome.changed) await write(fileName, data);
    return outcome.value;
  });
}

/** Update an existing record by id */
async function update(fileName, id, patch) {
  const d1 = getCloudflareD1Config();
  const tableName = getRelationalTable(d1, fileName);
  if (d1 && tableName) {
    return queueWrite(fileName, async () => {
      const existing = await getById(fileName, id);
      if (!existing) return null;
      const updated = { ...existing, ...patch };
      const row = toRelationalRow(fileName, updated);
      const updateCols = Object.keys(row).filter((c) => c !== 'id' && c !== 'created_at');
      const setSql = updateCols.map((c) => `${c} = ?`).join(', ');
      await d1Query(
        d1,
        `UPDATE ${tableName} SET ${setSql} WHERE id = ?`,
        [...updateCols.map((c) => row[c]), id]
      );
      return updated;
    });
  }
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    const index = data.findIndex(r => r.id === id);
    if (index === -1) return null;
    const updated = { ...data[index], ...patch };
    data[index] = updated;
    await write(fileName, data);
    return updated;
  });
}

/** Delete a record by id */
async function del(fileName, id) {
  const d1 = getCloudflareD1Config();
  const tableName = getRelationalTable(d1, fileName);
  if (d1 && tableName) {
    return queueWrite(fileName, async () => {
      await d1Query(d1, `DELETE FROM ${tableName} WHERE id = ?`, [id]);
    });
  }
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    const filtered = data.filter(r => r.id !== id);
    await write(fileName, filtered);
  });
}

/** Find a record by id */
async function getById(fileName, id) {
  const d1 = getCloudflareD1Config();
  const tableName = getRelationalTable(d1, fileName);
  if (d1 && tableName) {
    const { results } = await d1Query(
      d1,
      `SELECT data FROM ${tableName} WHERE id = ? LIMIT 1`,
      [id]
    );
    if (results[0]) {
      return results[0].data !== undefined ? parseJsonValue(results[0].data, results[0]) : results[0];
    }
    return null;
  }
  const data = await read(fileName);
  if (!Array.isArray(data)) return null;
  return data.find(r => r.id === id) || null;
}

/** Generic search using a predicate function */
async function find(fileName, predicate) {
  const data = await read(fileName);
  if (!Array.isArray(data)) return [];
  return data.filter(predicate);
}

/** Query filtered rows using indexed relational columns when available */
async function query(fileName, filters = {}) {
  if (typeof filters === 'function') {
    return find(fileName, filters);
  }
  const criteria = filters && typeof filters === 'object' ? filters : {};
  const entries = Object.entries(criteria).filter(([, v]) => v !== undefined);
  const d1 = getCloudflareD1Config();
  const tableName = getRelationalTable(d1, fileName);

  if (d1 && tableName && entries.length > 0) {
    const colMap = RELATIONAL_FILTER_COLUMNS[fileName] || {};
    const whereClauses = [];
    const whereParams = [];
    const remainingEntries = [];
    for (const [key, val] of entries) {
      const col = colMap[key];
      if (col && (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean')) {
        whereClauses.push(`${col} = ?`);
        whereParams.push(typeof val === 'boolean' ? (val ? 1 : 0) : val);
      } else {
        remainingEntries.push([key, val]);
      }
    }
    const records = await readAllRelational(d1, tableName, 'data', whereClauses.join(' AND '), whereParams);
    if (remainingEntries.length === 0) return records;
    return records.filter((item) =>
      item &&
      remainingEntries.every(([k, v]) => (k === 'active' && v === true ? item.active !== false : item[k] === v))
    );
  }

  const records = await read(fileName);
  if (!Array.isArray(records)) return [];
  if (entries.length === 0) return records;
  return records.filter((item) =>
    item &&
    entries.every(([k, v]) => (k === 'active' && v === true ? item.active !== false : item[k] === v))
  );
}

/** Execute atomic SQL operations in Cloudflare D1 when configured; returns { ok: false, skipped: true } locally */
async function rpc(fnName, params = {}) {
  const d1 = getCloudflareD1Config();
  if (!d1) return { ok: false, skipped: true, data: null };

  try {
    if (fnName === 'consume_rate_limit') {
      const bucketKey = String(params.p_bucket_key || '');
      const windowMs = Math.max(1000, Number(params.p_window_ms) || 60000);
      const max = Math.max(1, Number(params.p_max) || 60);
      const nowMs = Date.now();
      const nextResetMs = nowMs + windowMs;
      const nowIso = new Date(nowMs).toISOString();
      const { results } = await d1Query(
        d1,
        `INSERT INTO campus_rate_limits (bucket_key, count, reset_at, updated_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           count = CASE WHEN campus_rate_limits.reset_at <= ? THEN 1 ELSE campus_rate_limits.count + 1 END,
           reset_at = CASE WHEN campus_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE campus_rate_limits.reset_at END,
           updated_at = excluded.updated_at
         RETURNING count, reset_at`,
        [bucketKey, nextResetMs, nowIso, nowMs, nowMs]
      );
      const row = results[0] || {};
      const count = Number(row.count || 1);
      const resetAt = Number(row.reset_at || nextResetMs);
      return {
        ok: true,
        skipped: false,
        data: {
          allowed: count <= max,
          count,
          retry_after_seconds: Math.max(1, Math.ceil((resetAt - nowMs) / 1000)),
        },
      };
    }

    if (fnName === 'reserve_classroom_atomic') {
      const id = String(params.p_id || '');
      const classroomId = String(params.p_classroom_id || '');
      const studentId = String(params.p_student_id || '');
      const date = String(params.p_date || '');
      const startTime = String(params.p_start_time || '');
      const endTime = String(params.p_end_time || '');
      const payload = params.p_payload && typeof params.p_payload === 'object' ? params.p_payload : {};
      const nowIso = new Date().toISOString();
      const { results, meta } = await d1Query(
        d1,
        `INSERT INTO campus_classroom_reservations (id, classroom_id, student_id, date, status, active, created_at, updated_at, data)
         SELECT ?, ?, ?, ?, ?, 1, ?, ?, ?
         WHERE NOT EXISTS (
           SELECT 1 FROM campus_classroom_reservations
           WHERE classroom_id = ?
             AND date = ?
             AND active = 1
             AND lower(coalesce(status, 'confirmed')) NOT IN ('cancelled', 'canceled', 'rejected', 'denied', 'expired', 'completed', 'resolved', 'released')
             AND json_extract(data, '$.startTime') < ?
             AND json_extract(data, '$.endTime') > ?
         )`,
        [
          id,
          classroomId,
          studentId,
          date,
          payload.status || 'confirmed',
          asIsoOrNow(payload.createdAt),
          nowIso,
          JSON.stringify(payload),
          classroomId,
          date,
          endTime,
          startTime,
        ]
      );
      const inserted = results[0]?.inserted !== undefined
        ? Boolean(results[0].inserted)
        : Number(meta?.changes || 0) > 0;
      return { ok: true, skipped: false, data: { inserted, id } };
    }

    if (fnName === 'book_lab_computer_atomic') {
      const id = String(params.p_id || '');
      const labId = String(params.p_lab_id || '');
      const computerId = String(params.p_computer_id || '');
      const userId = String(params.p_user_id || '');
      const date = String(params.p_date || '');
      const startTime = String(params.p_start_time || '');
      const endTime = String(params.p_end_time || '');
      const payload = params.p_payload && typeof params.p_payload === 'object' ? params.p_payload : {};
      const nowIso = new Date().toISOString();
      const { results, meta } = await d1Query(
        d1,
        `INSERT INTO campus_lab_bookings (id, lab_id, computer_id, user_id, date, status, active, created_at, updated_at, data)
         SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?, ?
         WHERE NOT EXISTS (
           SELECT 1 FROM campus_lab_bookings
           WHERE lab_id = ?
             AND computer_id = ?
             AND date = ?
             AND active = 1
             AND lower(coalesce(status, '')) IN ('confirmed', 'approved')
             AND json_extract(data, '$.startTime') < ?
             AND json_extract(data, '$.endTime') > ?
         )`,
        [
          id,
          labId,
          computerId,
          userId,
          date,
          payload.status || 'confirmed',
          asIsoOrNow(payload.createdAt),
          nowIso,
          JSON.stringify(payload),
          labId,
          computerId,
          date,
          endTime,
          startTime,
        ]
      );
      const inserted = results[0]?.inserted !== undefined
        ? Boolean(results[0].inserted)
        : Number(meta?.changes || 0) > 0;
      return { ok: true, skipped: false, data: { inserted, id } };
    }

    return { ok: false, skipped: false, error: `Unsupported D1 RPC: ${fnName}`, data: null };
  } catch (err) {
    return { ok: false, skipped: false, error: err.message || 'Cloudflare D1 operation failed', data: null };
  }
}

export default {
  read,
  write,
  query,
  rpc,
  add,
  addIf,
  mutate,
  update,
  delete: del,
  getById,
  find,
  generateId,
  getStorageInfo,
  RELATIONAL_TABLE_MAP,
  toRelationalRow,
};
