import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientAssetPath, MIME_TYPES } from '../worker/index.js';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const dist = resolve(root, 'dist');
const assets = {};

async function collect(directory, relative = '') {
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.') || (relative === '' && entry.name === 'server')) continue;
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Client assets cannot include symbolic links: ${path}`);
    if (entry.isDirectory()) { await collect(resolve(directory, entry.name), path); continue; }
    if (!entry.isFile() || !clientAssetPath(`/${path}`)) throw new Error(`Unsupported file in client assets: ${path}`);
    const bytes = await readFile(resolve(directory, entry.name));
    assets[`/${path}`] = { type: MIME_TYPES[extname(path).toLowerCase()], size: bytes.length,
      etag: `"${createHash('sha256').update(bytes).digest('hex')}"`, body: bytes.toString('base64') };
  }
}

await collect(dist);
if (!assets['/index.html'] || !assets['/app.mjs']) throw new Error('The existing client index and app entry must be present.');
// A GitHub checkout builds without a ChatGPT Sites deployment identity.
// When supplied locally, preserve the actual Sites configuration verbatim.
let manifest;
try {
  manifest = JSON.parse(await readFile(resolve(root, '.openai/hosting.json'), 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
if (manifest !== undefined && (!manifest || Array.isArray(manifest) || typeof manifest.project_id !== 'string' || !manifest.project_id.trim() || Object.hasOwn(manifest, 'static'))) {
  throw new Error('A local Sites manifest needs its actual project_id and must omit static for a Worker build.');
}
const template = await readFile(resolve(root, 'worker/index.js'), 'utf8');
const marker = '/* NEXTSTEP_STATIC_ASSETS */ Object.freeze({})';
if (template.split(marker).length !== 2) throw new Error('The Worker asset-injection marker must appear exactly once.');
const compiled = template.replace(marker, `Object.freeze(${JSON.stringify(assets)})`);
const entry = resolve(dist, 'server/index.js');
await mkdir(dirname(entry), { recursive: true });
await writeFile(entry, compiled);
if (manifest !== undefined) {
  await mkdir(resolve(dist, '.openai'), { recursive: true });
  await writeFile(resolve(dist, '.openai/hosting.json'), `${JSON.stringify(manifest, null, 2)}\n`);
} else {
  // Do not carry a previous deployment's metadata into a portable build.
  await rm(resolve(dist, '.openai/hosting.json'), { force: true });
}
console.log(`Built Worker with ${Object.keys(assets).length} embedded client assets (${Buffer.byteLength(compiled).toLocaleString('en-US')} bytes).`);
console.log(manifest === undefined ? 'Portable build: no Sites deployment metadata included.' : 'Included the local Sites hosting configuration.');
