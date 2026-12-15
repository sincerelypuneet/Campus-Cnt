import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.join(rootDir, 'frontend');
const outputDir = path.join(rootDir, 'frontend-dist');

const hashFile = (content) => crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
const isAssetReference = (reference) => /\.(css|js)(?:$|\?)/i.test(reference);

let esbuild = null;
try {
  esbuild = await import('esbuild');
} catch {
  esbuild = null;
}

function minifyWithEsbuild(text, loader) {
  if (!esbuild) return null;
  try {
    return esbuild.transformSync(text, { loader, minify: true, target: 'es2020' }).code.trim();
  } catch {
    return null;
  }
}

// Conservative dependency-free minifiers (no new build dependency).
// Strategy: strip comments, collapse whitespace outside strings/regexes,
// preserve string/template/regex literals verbatim, keep a newline where
// ASI could matter. Output is verified with `node --check` in tests.
const WORD_CHAR = /[A-Za-z0-9_$]/;

function minifyJs(source) {
  const out = [];
  let lastChar = '';
  let pendingSpace = false;
  let pendingNewline = false;
  let i = 0;
  const len = source.length;

  const flushPending = (nextChar) => {
    if (!pendingSpace && !pendingNewline) return;
    if (out.length) {
      const prev = lastChar;
      const dropAround = (c1, c2) =>
        !WORD_CHAR.test(c1) && !WORD_CHAR.test(c2) &&
        !(c1 === '/' && (c2 === '/' || c2 === '*')) &&
        !((c1 === '+' || c1 === '-') && c2 === c1) &&
        !(c1 === '+' && c2 === '+') && !(c1 === '-' && c2 === '-');
      const prevIsValueEnd = /[A-Za-z0-9_$)\]}'"]/.test(prev);
      if (pendingNewline && prevIsValueEnd && nextChar && !'(,[{:;'.includes(prev)) {
        out.push('\n');
      } else if (!(prev && nextChar && dropAround(prev, nextChar))) {
        out.push(' ');
      }
    }
    pendingSpace = false;
    pendingNewline = false;
  };
  const emit = (text) => {
    flushPending(text[0]);
    out.push(text);
    lastChar = text[text.length - 1];
  };
  const copyString = (quote) => {
    let j = i;
    j += 1;
    while (j < len) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      j += 1;
      if (ch === quote) break;
    }
    emit(source.slice(i, j));
    i = j;
  };
  const copyTemplate = () => {
    // Verbatim copy; ${ } nesting tracked so inner backticks don't end it early.
    let j = i + 1;
    let depth = 0;
    while (j < len) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (depth === 0 && ch === '`') { j += 1; break; }
      if (ch === '$' && source[j + 1] === '{') { depth += 1; j += 2; continue; }
      if (depth > 0) {
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        else if (ch === "'" || ch === '"') {
          const q = ch;
          j += 1;
          while (j < len) { if (source[j] === '\\') j += 2; else if (source[j] === q) { j += 1; break; } else j += 1; }
          continue;
        } else if (ch === '`') {
          j += 1;
          while (j < len) { if (source[j] === '\\') j += 2; else if (source[j] === '`') { j += 1; break; } else j += 1; }
          continue;
        }
      }
      j += 1;
    }
    emit(source.slice(i, j));
    i = j;
  };

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      if (ch === '\n') pendingNewline = true;
      pendingSpace = true;
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < len && source[i] !== '\n') i += 1;
      pendingSpace = true;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const comment = source.slice(i, end === -1 ? len : end + 2);
      if (comment.includes('\n')) pendingNewline = true;
      pendingSpace = true;
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') { copyString(ch); continue; }
    if (ch === '`') { copyTemplate(); continue; }
    if (ch === '/') {
      const prev = lastChar;
      const regexAllowed = !prev || '(,=:[!&|?{};+-*%<>~^'.includes(prev) ||
        /(return|typeof|case|in|of|new|delete|void|instanceof|yield|await)$/.test(out.join('').slice(-12));
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        while (j < len) {
          const c = source[j];
          if (c === '\\') { j += 2; continue; }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) { j += 1; break; }
          else if (c === '\n') break;
          j += 1;
        }
        while (j < len && /[a-z]/i.test(source[j])) j += 1;
        emit(source.slice(i, j));
        i = j;
        continue;
      }
    }
    emit(ch);
    i += 1;
  }
  return out.join('').trim();
}

function minifyCss(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  let pendingSpace = false;
  while (i < len) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      pendingSpace = true;
      continue;
    }
    if (/\s/.test(ch)) { pendingSpace = true; i += 1; continue; }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < len) { if (source[j] === '\\') j += 2; else if (source[j] === ch) { j += 1; break; } else j += 1; }
      if (pendingSpace && out && !'{}:;,>~+'.includes(out[out.length - 1]) && !'{}:;,>~+'.includes(ch)) out += ' ';
      out += source.slice(i, j);
      pendingSpace = false;
      i = j;
      continue;
    }
    if (pendingSpace && out && !'{}:;,>~+('.includes(out[out.length - 1]) && !'{}:;,>~+)'.includes(ch)) out += ' ';
    if (ch === '}' && out.endsWith(';')) out = out.slice(0, -1);
    out += ch;
    pendingSpace = false;
    i += 1;
  }
  return out.trim();
}

await fs.rm(outputDir, { recursive: true, force: true });
await fs.mkdir(outputDir, { recursive: true });

const sourceEntries = await fs.readdir(sourceDir, { withFileTypes: true });
const assetHashes = new Map();
const minifiedAssets = new Map();

for (const entry of sourceEntries) {
  const sourcePath = path.join(sourceDir, entry.name);
  if (entry.isDirectory()) continue;
  const content = await fs.readFile(sourcePath);
  if (/\.(css|js)$/i.test(entry.name)) {
    const text = content.toString('utf8');
    const minified = entry.name.endsWith('.css')
      ? (minifyWithEsbuild(text, 'css') ?? minifyCss(text))
      : (minifyWithEsbuild(text, 'js') ?? minifyJs(text));
    minifiedAssets.set(entry.name, minified);
    assetHashes.set(entry.name, hashFile(minified));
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
    let sw = minifiedAssets.get(entry.name) || content.toString('utf8');
    sw = sw.replace(/campusspace-shell-v\d+/g, `campusspace-shell-${buildHash}`);
    sw = sw.replace(/campusspace-shell-[a-z0-9]+/g, `campusspace-shell-${buildHash}`);
    sw = sw.replace(/['"]\/([^/'"]+\.(?:css|js))[^'"]*['"]/gi, (match, assetPath) => {
      const hash = assetHashes.get(assetPath);
      return hash ? `'/${assetPath}?v=${hash}'` : match;
    });
    content = Buffer.from(sw);
  } else if (minifiedAssets.has(entry.name)) {
    content = Buffer.from(minifiedAssets.get(entry.name));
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
