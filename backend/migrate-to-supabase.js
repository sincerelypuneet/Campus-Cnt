// backend/migrate-to-supabase.js
// Uploads local JSON data under backend/data/ into Supabase Postgres
// (relational entity tables + fallback collections).
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node backend/migrate-to-supabase.js

import dotenv from 'dotenv';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const modeArg = process.argv.find((arg) => arg.startsWith('--mode='));
const requestedMode = modeArg ? modeArg.split('=')[1] : (process.env.SUPABASE_STORAGE_MODE || 'relational');
process.env.SUPABASE_STORAGE_MODE = requestedMode === 'collections' ? 'collections' : 'relational';

const { default: db } = await import('./db.js');

const url = String(process.env.SUPABASE_URL || '').trim();
const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

if (!url || !key) {
  console.error('Error: Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before running migration.');
  process.exit(1);
}

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'data');
const files = (await fs.readdir(dataDir)).filter((name) => name.endsWith('.json')).sort();

console.log(`Migrating ${files.length} JSON collections to Supabase (mode=${process.env.SUPABASE_STORAGE_MODE})...`);

for (const fileName of files) {
  const raw = await fs.readFile(path.join(dataDir, fileName), 'utf8');
  const parsed = JSON.parse(raw);
  await db.write(fileName, parsed);
  const count = Array.isArray(parsed) ? `${parsed.length} rows` : 'object';
  console.log(`  ✓ ${fileName} (${count})`);
}

console.log('Migration complete.');
