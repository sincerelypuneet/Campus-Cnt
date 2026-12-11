// backend/db.js

import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';

const bundledDataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'data');
const dataDir = process.env.VERCEL ? path.join('/tmp', 'campusspace-data') : bundledDataDir;
const pendingWrites = new Map(); // fileName -> promise chain
let seedPromise = null;

const SUPABASE_TABLE = process.env.SUPABASE_COLLECTION_TABLE || 'campusspace_collections';

function getSupabaseConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey) return null;
  return { url, serviceKey };
}

function getStorageInfo() {
  const supabase = getSupabaseConfig();
  if (supabase) {
    return {
      mode: 'supabase',
      persistent: true,
      label: 'Supabase Postgres',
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

async function ensureStore() {
  if (getSupabaseConfig()) return;
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    await fs.mkdir(dataDir, { recursive: true });
    if (!process.env.VERCEL) return;
    let seedFiles = [];
    try {
      seedFiles = (await fs.readdir(bundledDataDir)).filter((name) => name.endsWith('.json'));
    } catch (_) {
      return;
    }
    await Promise.all(seedFiles.map(async (fileName) => {
      const dest = path.join(dataDir, fileName);
      try {
        await fs.access(dest);
      } catch {
        await fs.copyFile(path.join(bundledDataDir, fileName), dest);
      }
    }));
  })();
  return seedPromise;
}

/** Utility: Resolve a safe file path within the data directory */
function resolveFile(fileName) {
  const fullPath = path.resolve(dataDir, fileName);
  if (!fullPath.startsWith(dataDir)) {
    throw new Error('Attempt to access file outside data directory');
  }
  return fullPath;
}

/** Load JSON, handling corrupted files or Supabase storage */
async function read(fileName) {
  const supabase = getSupabaseConfig();
  if (supabase) {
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
  const id = generateId();
  const newRecord = { id, ...record };
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    data.push(newRecord);
    await write(fileName, data);
    return newRecord;
  });
}

async function addIf(fileName, record, conflictsWith) {
  const newRecord = { id: generateId(), ...record };
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    const conflict = data.find(conflictsWith);
    if (conflict) return { inserted: false, conflict };
    data.push(newRecord);
    await write(fileName, data);
    return { inserted: true, record: newRecord };
  });
}

async function mutate(fileName, operation) {
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    const outcome = operation(data);
    if (outcome.changed) await write(fileName, data);
    return outcome.value;
  });
}

/** Update an existing record by id */
async function update(fileName, id, patch) {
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
  return queueWrite(fileName, async () => {
    const data = await read(fileName);
    if (!Array.isArray(data)) throw new Error(`${fileName} is not an array`);
    const filtered = data.filter(r => r.id !== id);
    await write(fileName, filtered);
  });
}

/** Find a record by id */
async function getById(fileName, id) {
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

export default {
  read,
  write,
  add,
  addIf,
  mutate,
  update,
  delete: del,
  getById,
  find,
  generateId,
  getStorageInfo,
};
