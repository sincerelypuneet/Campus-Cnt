import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.join(rootDir, 'frontend');
const outputDir = path.join(rootDir, 'frontend-dist');

const hashFile = (content) => crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
const isAssetReference = (reference) => /\.(css|js)(?:$|\?)/i.test(reference);

await fs.rm(outputDir, { recursive: true, force: true });
await fs.mkdir(outputDir, { recursive: true });

const sourceEntries = await fs.readdir(sourceDir, { withFileTypes: true });
const assetHashes = new Map();

for (const entry of sourceEntries) {
  const sourcePath = path.join(sourceDir, entry.name);
  if (entry.isDirectory()) continue;

  const content = await fs.readFile(sourcePath);
  if (/\.(css|js)$/i.test(entry.name)) {
    assetHashes.set(entry.name, hashFile(content));
  }
}

let buildHashInput = '';
for (const entry of [...sourceEntries].sort((a, b) => a.name.localeCompare(b.name))) {
  if (!entry.isDirectory()) {
    const content = await fs.readFile(path.join(sourceDir, entry.name));
    buildHashInput += `${entry.name}:${hashFile(content)}\n`;
  }
}
const buildHash = hashFile(buildHashInput);

for (const entry of sourceEntries) {
  const sourcePath = path.join(sourceDir, entry.name);
  const outputPath = path.join(outputDir, entry.name);
  if (entry.isDirectory()) continue;

  let content = await fs.readFile(sourcePath);

  if (entry.name.endsWith('.html')) {
    let html = content.toString('utf8');
    html = html.replace(/\b(href|src)="([^"]+)"/gi, (match, attribute, reference) => {
      if (!isAssetReference(reference)) return match;

      const cleanReference = reference.split(/[?#]/)[0];
      const assetName = path.posix.basename(cleanReference);
      const hash = assetHashes.get(assetName);
      if (!hash) return match;

      const prefix = cleanReference.slice(0, cleanReference.length - assetName.length);
      return `${attribute}="${prefix}${assetName}?v=${hash}"`;
    });
    content = Buffer.from(html);
  } else if (entry.name === 'sw.js') {
    let sw = content.toString('utf8');
    sw = sw.replace(/campusspace-shell-v\d+/g, `campusspace-shell-${buildHash}`);
    sw = sw.replace(/['"]\/([^/'"]+\.(?:css|js))[^'"]*['"]/gi, (match, assetPath) => {
      const hash = assetHashes.get(assetPath);
      return hash ? `'/${assetPath}?v=${hash}'` : match;
    });
    content = Buffer.from(sw);
  }

  await fs.writeFile(outputPath, content);
}

const manifest = Object.fromEntries(
  [...assetHashes.entries()].sort(([a], [b]) => a.localeCompare(b))
);
await fs.writeFile(
  path.join(outputDir, 'asset-manifest.json'),
  `${JSON.stringify({ buildHash, assets: manifest }, null, 2)}\n`
);

console.log(`Built ${assetHashes.size} versioned frontend assets (${buildHash})`);
