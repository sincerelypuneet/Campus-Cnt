import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from './db.js';
import {
  getEnvVar,
  getWorkerEnv,
  runWithWorkerContext,
  trackBackgroundTask,
} from './runtimeEnv.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createMockD1Binding() {
  const tables = new Map();
  const executed = [];

  function ensureTable(name) {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  }

  return {
    executed,
    tables,
    prepare(sql) {
      let boundParams = [];
      const stmt = {
        bind(...params) {
          for (const param of params) {
            assert.notEqual(param, undefined, 'D1 bindings must not receive undefined parameters');
          }
          boundParams = params;
          return stmt;
        },
        async all() {
          executed.push({ sql, params: boundParams, method: 'all' });
          const cleanSql = sql.trim();

          if (/^SELECT\s+records\s+FROM\s+([a-zA-Z0-9_]+)/i.test(cleanSql)) {
            const tableName = /^SELECT\s+records\s+FROM\s+([a-zA-Z0-9_]+)/i.exec(cleanSql)[1];
            const hit = ensureTable(tableName).get(boundParams[0]);
            return { success: true, results: hit ? [{ records: hit.records }] : [], meta: {} };
          }

          if (/^SELECT\s+data\s+FROM\s+([a-zA-Z0-9_]+)/i.test(cleanSql)) {
            const tableName = /^SELECT\s+data\s+FROM\s+([a-zA-Z0-9_]+)/i.exec(cleanSql)[1];
            const table = ensureTable(tableName);
            if (/WHERE\s+id\s*=\s*\?/i.test(cleanSql)) {
              const hit = table.get(boundParams[0]);
              return { success: true, results: hit ? [{ data: hit.data }] : [], meta: {} };
            }
            const rows = Array.from(table.values()).map((r) => ({ data: r.data }));
            return { success: true, results: rows, meta: {} };
          }

          if (/^INSERT\s+INTO\s+campus_rate_limits/i.test(cleanSql)) {
            return {
              success: true,
              results: [{ count: 1, reset_at: Date.now() + 60000 }],
              meta: { changes: 1 },
            };
          }

          return { success: true, results: [], meta: {} };
        },
        async run() {
          executed.push({ sql, params: boundParams, method: 'run' });
          const cleanSql = sql.trim();

          if (/^INSERT\s+INTO\s+campusspace_collections/i.test(cleanSql)) {
            const [colName, records, updatedAt] = boundParams;
            ensureTable('campusspace_collections').set(colName, { collection_name: colName, records, updated_at: updatedAt });
            return { success: true, results: [], meta: { changes: 1 } };
          }

          if (/^INSERT\s+INTO\s+([a-zA-Z0-9_]+)\s+\([^)]+\)\s+SELECT/i.test(cleanSql)) {
            const tableName = /^INSERT\s+INTO\s+([a-zA-Z0-9_]+)/i.exec(cleanSql)[1];
            const id = boundParams[0];
            const table = ensureTable(tableName);
            if (table.has(id)) {
              return { success: true, results: [], meta: { changes: 0 } };
            }
            table.set(id, { id, data: boundParams[7] });
            return { success: true, results: [], meta: { changes: 1 } };
          }

          if (/^INSERT\s+INTO\s+([a-zA-Z0-9_]+)/i.test(cleanSql)) {
            const tableName = /^INSERT\s+INTO\s+([a-zA-Z0-9_]+)/i.exec(cleanSql)[1];
            const colsMatch = /\(([^)]+)\)\s+VALUES/i.exec(cleanSql);
            const cols = colsMatch ? colsMatch[1].split(',').map((c) => c.trim()) : [];
            const row = {};
            cols.forEach((c, idx) => {
              row[c] = boundParams[idx];
            });
            ensureTable(tableName).set(row.id, row);
            return { success: true, results: [], meta: { changes: 1 } };
          }

          if (/^UPDATE\s+([a-zA-Z0-9_]+)/i.test(cleanSql)) {
            const tableName = /^UPDATE\s+([a-zA-Z0-9_]+)/i.exec(cleanSql)[1];
            const setMatch = /SET\s+(.+?)\s+WHERE\s+id\s*=\s*\?/i.exec(cleanSql);
            const setCols = setMatch ? setMatch[1].split(',').map((p) => p.split('=')[0].trim()) : [];
            const id = boundParams[setCols.length];
            const table = ensureTable(tableName);
            const existing = table.get(id) || { id };
            setCols.forEach((c, idx) => {
              existing[c] = boundParams[idx];
            });
            table.set(id, existing);
            return { success: true, results: [], meta: { changes: 1 } };
          }

          if (/^DELETE\s+FROM\s+([a-zA-Z0-9_]+)/i.test(cleanSql)) {
            const tableName = /^DELETE\s+FROM\s+([a-zA-Z0-9_]+)/i.exec(cleanSql)[1];
            ensureTable(tableName).delete(boundParams[0]);
            return { success: true, results: [], meta: { changes: 1 } };
          }

          return { success: true, results: [], meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  };
}

test('runtimeEnv isolates Worker env/ctx across concurrent requests and preserves ctx.waitUntil receiver', async () => {
  assert.equal(getWorkerEnv(), null);

  let waitUntilReceiverA = null;
  let waitUntilReceiverB = null;
  const waitedPromises = [];

  const ctxA = {
    tag: 'A',
    waitUntil(p) {
      waitUntilReceiverA = this.tag;
      waitedPromises.push(p);
    },
  };
  const ctxB = {
    tag: 'B',
    waitUntil(p) {
      waitUntilReceiverB = this.tag;
      waitedPromises.push(p);
    },
  };

  await Promise.all([
    runWithWorkerContext({ env: { WORKER_VAR: 'alpha' }, ctx: ctxA }, async () => {
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(getEnvVar('WORKER_VAR'), 'alpha');
      trackBackgroundTask(Promise.resolve('a-done'));
    }),
    runWithWorkerContext({ env: { WORKER_VAR: 'beta' }, ctx: ctxB }, async () => {
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(getEnvVar('WORKER_VAR'), 'beta');
      trackBackgroundTask(Promise.resolve('b-done'));
    }),
  ]);

  assert.equal(waitUntilReceiverA, 'A');
  assert.equal(waitUntilReceiverB, 'B');
  await Promise.all(waitedPromises);
  assert.equal(getWorkerEnv(), null);
});

test('db.js uses native Cloudflare D1 Worker binding (env.DB) cleanly for CRUD and atomic operations', async () => {
  const mockDb = createMockD1Binding();
  const workerEnv = {
    DB: mockDb,
    CLOUDFLARE_STORAGE_MODE: 'relational',
  };

  await runWithWorkerContext({ env: workerEnv, ctx: { waitUntil() {} } }, async () => {
    const info = db.getStorageInfo();
    assert.equal(info.mode, 'cloudflare-d1');
    assert.equal(info.via, 'worker-binding');
    assert.equal(info.storageMode, 'relational');
    assert.equal(info.persistent, true);

    const added = await db.add('students.json', {
      fullName: 'Worker Binding Student',
      email: 'worker.stu@college.edu',
      department: 'CSE',
    });
    assert.ok(added.id);

    const found = await db.getById('students.json', added.id);
    assert.equal(found.fullName, 'Worker Binding Student');

    const updated = await db.update('students.json', added.id, { semester: 'Sem 6' });
    assert.equal(updated.semester, 'Sem 6');

    const rows = await db.query('students.json', { email: 'worker.stu@college.edu', active: true });
    assert.equal(rows.length, 1);

    const resRpc = await db.rpc('reserve_classroom_atomic', {
      p_id: 'wr-1',
      p_classroom_id: 'room-1',
      p_student_id: 'stu-1',
      p_date: '2026-12-28',
      p_start_time: '10:00',
      p_end_time: '11:00',
      p_payload: { id: 'wr-1', status: 'confirmed' },
    });
    assert.equal(resRpc.ok, true);
    assert.equal(resRpc.data.inserted, true);

    const rateRpc = await db.rpc('consume_rate_limit', { p_bucket_key: 'rl:worker', p_window_ms: 60000, p_max: 10 });
    assert.equal(rateRpc.ok, true);
    assert.equal(rateRpc.data.allowed, true);

    await db.delete('students.json', added.id);
    const afterDel = await db.getById('students.json', added.id);
    assert.equal(afterDel, null);
  });

  assert.ok(mockDb.executed.some((entry) => entry.sql.includes('campus_students')));
});

test('wrangler.jsonc, worker.js, and built static _headers match Cloudflare Workers requirements', async () => {
  const wranglerConfig = JSON.parse(await fs.readFile(path.join(rootDir, 'wrangler.jsonc'), 'utf8'));
  assert.equal(wranglerConfig.main, 'backend/worker.js');
  assert.ok(wranglerConfig.compatibility_flags.includes('nodejs_compat'));
  assert.equal(wranglerConfig.assets.directory, './frontend-dist');
  assert.equal(wranglerConfig.assets.binding, 'ASSETS');
  assert.equal(wranglerConfig.d1_databases[0].binding, 'DB');
  assert.ok(Array.isArray(wranglerConfig.triggers.crons) && wranglerConfig.triggers.crons.length >= 1);
  assert.equal(wranglerConfig.observability.enabled, true);
  assert.equal(wranglerConfig.observability.traces.enabled, true);

  const workerSrc = await fs.readFile(path.join(__dirname, 'worker.js'), 'utf8');
  assert.match(workerSrc, /handleAsNodeRequest/);
  assert.match(workerSrc, /async fetch\(request, env, ctx\)/);
  assert.match(workerSrc, /async scheduled\(controller, env, ctx\)/);

  const builtHeaders = await fs.readFile(path.join(rootDir, 'frontend-dist', '_headers'), 'utf8');
  assert.match(builtHeaders, /\/sw\.js/);
  assert.match(builtHeaders, /Cache-Control:\s*no-cache,\s*no-store,\s*must-revalidate/);
});
