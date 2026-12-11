import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = path.join(rootDir, 'backend');

const cliArgs = process.argv.slice(2).filter((arg) => arg !== '--');
let targetTests = cliArgs;
if (targetTests.length === 0) {
  const entries = await fs.readdir(backendDir);
  targetTests = entries
    .filter((name) => name.endsWith('.test.js'))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => path.join('backend', name));
}

const tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'campusspace-test-'));

let exitCode = 1;
try {
  const child = spawn(
    process.execPath,
    ['--test', '--test-concurrency=1', ...targetTests],
    {
      cwd: rootDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        CAMPUS_DATA_DIR: tempDataDir,
      },
    }
  );

  exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
} finally {
  await fs.rm(tempDataDir, { recursive: true, force: true }).catch(() => {});
}

process.exit(exitCode);
