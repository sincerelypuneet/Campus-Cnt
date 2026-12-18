// backend/migrate-to-cloudflare.js
// Uploads local JSON data under backend/data/ into Cloudflare D1 via REST API,
// or generates a SQL seed file with --out=<path> for `wrangler d1 execute --file=...`.
// Usage:
//   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_D1_DATABASE_ID=... CLOUDFLARE_API_TOKEN=... node backend/migrate-to-cloudflare.js
//   node backend/migrate-to-cloudflare.js --out=.wrangler/seed.sql

import dotenv from 'dotenv';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const modeArg = process.argv.find((arg) => arg.startsWith('--mode='));
const outArg = process.argv.find((arg) => arg.startsWith('--out='));
const requestedMode = modeArg ? modeArg.split('=')[1] : (process.env.CLOUDFLARE_STORAGE_MODE || 'relational');
process.env.CLOUDFLARE_STORAGE_MODE = requestedMode === 'collections' ? 'collections' : 'relational';

const { default: db } = await import('./db.js');

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'data');
const files = (await fs.readdir(dataDir)).filter((name) => name.endsWith('.json')).sort();

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? '1' : '0';
  return `'${String(val).replace(/'/g, "''")}'`;
}

if (outArg) {
  const outPath = path.resolve(outArg.slice('--out='.length));
  const statements = [];
  const tableNameDefault = String(process.env.CLOUDFLARE_D1_COLLECTION_TABLE || 'campusspace_collections').trim();

  for (const fileName of files) {
    const raw = await fs.readFile(path.join(dataDir, fileName), 'utf8');
    const parsed = JSON.parse(raw);
    const relTable = process.env.CLOUDFLARE_STORAGE_MODE === 'relational'
      ? db.RELATIONAL_TABLE_MAP[fileName]
      : null;

    if (relTable && Array.isArray(parsed)) {
      for (const record of parsed) {
        const row = db.toRelationalRow(fileName, record);
        const cols = Object.keys(row);
        const updateCols = cols.filter((c) => c !== 'id' && c !== 'created_at');
        statements.push(
          `INSERT INTO ${relTable} (${cols.join(', ')}) VALUES (${cols.map((c) => sqlLiteral(row[c])).join(', ')}) ` +
          `ON CONFLICT(id) DO UPDATE SET ${updateCols.map((c) => `${c} = excluded.${c}`).join(', ')};`
        );
      }
    } else {
      statements.push(
        `INSERT INTO ${tableNameDefault} (collection_name, records, updated_at) VALUES (` +
        `${sqlLiteral(fileName)}, ${sqlLiteral(JSON.stringify(parsed))}, ${sqlLiteral(new Date().toISOString())}) ` +
        `ON CONFLICT(collection_name) DO UPDATE SET records = excluded.records, updated_at = excluded.updated_at;`
      );
    }
  }

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${statements.join('\n')}\n`, 'utf8');
  console.log(`Generated ${statements.length} SQL statements in ${outPath} (mode=${process.env.CLOUDFLARE_STORAGE_MODE}).`);
  process.exit(0);
}

const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
const databaseId = String(process.env.CLOUDFLARE_D1_DATABASE_ID || '').trim();
const apiToken = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();

if (!accountId || !databaseId || !apiToken) {
  console.error(
    'Error: Set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, and CLOUDFLARE_API_TOKEN (or pass --out=<file.sql>).'
  );
  process.exit(1);
}

console.log(`Migrating ${files.length} JSON collections to Cloudflare D1 (mode=${process.env.CLOUDFLARE_STORAGE_MODE})...`);

for (const fileName of files) {
  const raw = await fs.readFile(path.join(dataDir, fileName), 'utf8');
  const parsed = JSON.parse(raw);
  await db.write(fileName, parsed);
  const count = Array.isArray(parsed) ? `${parsed.length} rows` : 'object';
  console.log(`  ✓ ${fileName} (${count})`);
}

console.log('Migration complete.');
