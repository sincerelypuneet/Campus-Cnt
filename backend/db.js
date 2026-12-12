// backend/db.js

import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';

const bundledDataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'data');
const pendingWrites = new Map(); // fileName -> promise chain
const seededDirs = new Map(); // dirPath -> promise

const SUPABASE_TABLE = process.env.SUPABASE_COLLECTION_TABLE || 'campusspace_collections';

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

function resolveDataDir() {
  const configured = typeof process.env.CAMPUS_DATA_DIR === 'string' ? process.env.CAMPUS_DATA_DIR.trim() : '';
  if (configured) return path.resolve(configured);
  return process.env.VERCEL ? path.join('/tmp', 'campusspace-data') : bundledDataDir;
}

function getSupabaseConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey) return null;
  const storageMode = String(process.env.SUPABASE_STORAGE_MODE || 'collections').trim().toLowerCase() === 'relational'
    ? 'relational'
    : 'collections';
  return { url, serviceKey, storageMode };
}

function getStorageInfo() {
  const supabase = getSupabaseConfig();
  if (supabase) {
    return {
      mode: 'supabase',
      storageMode: supabase.storageMode,
      persistent: true,
      label: supabase.storageMode === 'relational'
        ? 'Supabase Postgres (Relational)'
        : 'Supabase Postgres',
      table: SUPABASE_TABLE,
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

async function readBundledSeed(fileName) {
  try {
    const raw = await fs.readFile(path.join(bundledDataDir, fileName), 'utf8');
    return JSON.parse(raw);
  } catch {
    return defaultValueFor(fileName);
  }
}

async function supabaseFetch(config, queryPath, options = {}) {
  const response = await fetch(`${config.url}/rest/v1/${queryPath}`, {
    ...options,
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Supabase storage error (${response.status}): ${text || response.statusText}`);
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function readFromSupabase(config, fileName) {
  const rows = await supabaseFetch(
    config,
    `${encodeURIComponent(SUPABASE_TABLE)}?collection_name=eq.${encodeURIComponent(fileName)}&select=records`
  );
  if (Array.isArray(rows) && rows.length > 0 && rows[0].records !== undefined) {
    return rows[0].records;
  }
  const initial = await readBundledSeed(fileName);
  await writeToSupabase(config, fileName, initial);
  return initial;
}

async function writeToSupabase(config, fileName, data) {
  await supabaseFetch(
    config,
    `${encodeURIComponent(SUPABASE_TABLE)}?on_conflict=collection_name`,
    {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{
        collection_name: fileName,
        records: data,
        updated_at: new Date().toISOString(),
      }]),
    }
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
    data: normalized,
  };

  switch (fileName) {
    case 'users.json':
      return {
        ...base,
        email: normalized.email || null,
        role: normalized.role || null,
        student_id: normalized.studentId || null,
        teacher_id: normalized.teacherId || null,
        active: normalized.active !== false,
      };
    case 'students.json':
      return {
        ...base,
        email: normalized.email || null,
        student_id: normalized.studentId || null,
        department: normalized.department || null,
        program: normalized.program || null,
        semester: normalized.semester || null,
        active: normalized.active !== false,
      };
    case 'teachers.json':
      return {
        ...base,
        email: normalized.email || null,
        department_id: normalized.departmentId || null,
        active: normalized.active !== false,
      };
    case 'classrooms.json':
      return {
        ...base,
        room_number: normalized.roomNumber || normalized.name || null,
        building: normalized.building || null,
        floor: normalized.floor !== undefined && normalized.floor !== null ? String(normalized.floor) : null,
        active: normalized.active !== false,
      };
    case 'laboratories.json':
      return {
        ...base,
        name: normalized.name || null,
        category: normalized.category || null,
        building: normalized.building || null,
        active: normalized.active !== false,
      };
    case 'timetable.json':
      return {
        ...base,
        day: normalized.day || null,
        teacher_id: normalized.teacherId || null,
        classroom_id: normalized.classroomId || null,
        active: normalized.active !== false,
      };
    case 'classroom_reservations.json':
      return {
        ...base,
        classroom_id: normalized.classroomId || null,
        student_id: normalized.studentId || null,
        date: normalized.date || null,
        status: normalized.status || null,
        active: normalized.active !== false,
      };
    case 'lab_bookings.json':
      return {
        ...base,
        lab_id: normalized.labId || null,
        computer_id: normalized.computerId || null,
        user_id: normalized.userId || normalized.studentId || null,
        date: normalized.date || null,
        status: normalized.status || null,
        active: normalized.active !== false,
      };
    case 'maintenance.json':
      return {
        ...base,
        type: normalized.type || null,
        lab_id: normalized.labId || null,
        classroom_id: normalized.classroomId || null,
        date: normalized.date || normalized.startDate || null,
        status: normalized.status || null,
        active: normalized.active !== false,
      };
    case 'notifications.json':
      return {
        ...base,
        user_id: normalized.userId || null,
        target_role: normalized.targetRole || null,
        read: Boolean(normalized.read),
      };
    case 'timetable_overrides.json':
      return {
        ...base,
        classroom_id: normalized.classroomId || null,
        teacher_id: normalized.teacherId || null,
        start_date: normalized.startDate || normalized.date || null,
        end_date: normalized.endDate || normalized.date || null,
        mode: normalized.mode || null,
        active: normalized.active !== false,
      };
    case 'push_subscriptions.json':
      return {
        ...base,
        user_id: normalized.userId || null,
        role: normalized.role || null,
        endpoint: normalized.endpoint || null,
        active: normalized.active !== false,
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

async function readAllRelational(config, tableName, selectCols = 'data', extraQuery = '') {
  const pageSize = 1000;
  let offset = 0;
  const allRows = [];
  const suffix = extraQuery ? `&${extraQuery}` : '';
  while (true) {
    const chunk = await supabaseFetch(
      config,
      `${encodeURIComponent(tableName)}?select=${encodeURIComponent(selectCols)}${suffix}&order=created_at.asc,id.asc&limit=${pageSize}&offset=${offset}`,
      { headers: { Range: `${offset}-${offset + pageSize - 1}` } }
    );
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    allRows.push(...chunk);
    if (chunk.length < pageSize) break;
    offset += pageSize;
  }
  return selectCols === 'data'
    ? allRows.map((row) => (row && row.data !== undefined ? row.data : row))
    : allRows;
}

async function upsertRelationalRows(config, tableName, fileName, records) {
  const rows = (Array.isArray(records) ? records : []).map((r) => toRelationalRow(fileName, r));
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    await supabaseFetch(
      config,
      `${encodeURIComponent(tableName)}?on_conflict=id`,
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(batch),
      }
    );
  }
}

async function deleteRelationalIds(config, tableName, ids) {
  const uniqueIds = Array.from(new Set((Array.isArray(ids) ? ids : []).filter(Boolean)));
  for (let i = 0; i < uniqueIds.length; i += 150) {
    const slice = uniqueIds.slice(i, i + 150).map((id) => `"${String(id).replace(/"/g, '\\"')}"`);
    await supabaseFetch(
      config,
      `${encodeURIComponent(tableName)}?id=in.(${encodeURIComponent(slice.join(','))})`,
      { method: 'DELETE', headers: { Prefer: 'return=minimal' } }
    );
  }
}

async function writeFullRelational(config, tableName, fileName, records) {
  const list = Array.isArray(records) ? records : [];
  if (list.length === 0) {
    await supabaseFetch(
      config,
      `${encodeURIComponent(tableName)}?id=not.is.null`,
      { method: 'DELETE', headers: { Prefer: 'return=minimal' } }
    );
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
  if (getSupabaseConfig()) return;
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

/** Load JSON, handling corrupted files or Supabase storage */
async function read(fileName) {
  const supabase = getSupabaseConfig();
  if (supabase) {
    const tableName = getRelationalTable(supabase, fileName);
    if (tableName) return readAllRelational(supabase, tableName);
    return readFromSupabase(supabase, fileName);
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

/** Atomic write with backup or Supabase upsert */
async function write(fileName, data) {
  const supabase = getSupabaseConfig();
  if (supabase) {
    const tableName = getRelationalTable(supabase, fileName);
    if (tableName) {
      await writeFullRelational(supabase, tableName, fileName, data);
      return;
    }
    await writeToSupabase(supabase, fileName, data);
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
  const supabase = getSupabaseConfig();
  const tableName = getRelationalTable(supabase, fileName);
  if (supabase && tableName) {
    return queueWrite(fileName, async () => {
      await upsertRelationalRows(supabase, tableName, fileName, [newRecord]);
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
  const supabase = getSupabaseConfig();
  const tableName = getRelationalTable(supabase, fileName);
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    const conflict = data.find(conflictsWith);
    if (conflict) return { inserted: false, conflict };
    if (supabase && tableName) {
      await upsertRelationalRows(supabase, tableName, fileName, [newRecord]);
      return { inserted: true, record: newRecord };
    }
    data.push(newRecord);
    await write(fileName, data);
    return { inserted: true, record: newRecord };
  });
}

async function mutate(fileName, operation) {
  const supabase = getSupabaseConfig();
  const tableName = getRelationalTable(supabase, fileName);
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    if (supabase && tableName) {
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
          await upsertRelationalRows(supabase, tableName, fileName, changedRecords);
        }
        if (removedIds.length > 0) {
          await deleteRelationalIds(supabase, tableName, removedIds);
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
  const supabase = getSupabaseConfig();
  const tableName = getRelationalTable(supabase, fileName);
  if (supabase && tableName) {
    return queueWrite(fileName, async () => {
      const existing = await getById(fileName, id);
      if (!existing) return null;
      const updated = { ...existing, ...patch };
      await supabaseFetch(
        supabase,
        `${encodeURIComponent(tableName)}?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(toRelationalRow(fileName, updated)),
        }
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
  const supabase = getSupabaseConfig();
  const tableName = getRelationalTable(supabase, fileName);
  if (supabase && tableName) {
    return queueWrite(fileName, async () => {
      await supabaseFetch(
        supabase,
        `${encodeURIComponent(tableName)}?id=eq.${encodeURIComponent(id)}`,
        { method: 'DELETE', headers: { Prefer: 'return=minimal' } }
      );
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
  const supabase = getSupabaseConfig();
  const tableName = getRelationalTable(supabase, fileName);
  if (supabase && tableName) {
    const rows = await supabaseFetch(
      supabase,
      `${encodeURIComponent(tableName)}?id=eq.${encodeURIComponent(id)}&select=data&limit=1`
    );
    if (Array.isArray(rows) && rows[0]) {
      return rows[0].data !== undefined ? rows[0].data : rows[0];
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
  const supabase = getSupabaseConfig();
  const tableName = getRelationalTable(supabase, fileName);

  if (supabase && tableName && entries.length > 0) {
    const colMap = RELATIONAL_FILTER_COLUMNS[fileName] || {};
    const postgrestFilters = [];
    const remainingEntries = [];
    for (const [key, val] of entries) {
      const col = colMap[key];
      if (col && (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean')) {
        postgrestFilters.push(`${encodeURIComponent(col)}=eq.${encodeURIComponent(String(val))}`);
      } else {
        remainingEntries.push([key, val]);
      }
    }
    const records = await readAllRelational(supabase, tableName, 'data', postgrestFilters.join('&'));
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

/** Invoke a Supabase Postgres RPC when configured; returns { ok: false, skipped: true } locally */
async function rpc(fnName, params = {}) {
  const supabase = getSupabaseConfig();
  if (!supabase) return { ok: false, skipped: true, data: null };
  try {
    const data = await supabaseFetch(
      supabase,
      `rpc/${encodeURIComponent(fnName)}`,
      {
        method: 'POST',
        body: JSON.stringify(params || {}),
      }
    );
    return { ok: true, skipped: false, data };
  } catch (err) {
    return { ok: false, skipped: false, error: err.message || 'RPC call failed', data: null };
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
