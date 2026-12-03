import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { clientAssetPath } from '../worker/index.js';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const dist = resolve(root, 'dist');
const { default: worker } = await import('../dist/server/index.js');
assert.equal(typeof worker?.fetch, 'function', 'The Worker must default-export a fetch handler.');
let sourceManifest;
try {
  sourceManifest = JSON.parse(await readFile(resolve(root, '.openai/hosting.json'), 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
if (sourceManifest === undefined) {
  await assert.rejects(readFile(resolve(dist, '.openai/hosting.json'), 'utf8'), { code: 'ENOENT' }, 'Portable builds must not retain old Sites metadata.');
} else {
  const outputManifest = JSON.parse(await readFile(resolve(dist, '.openai/hosting.json'), 'utf8'));
  assert.deepEqual(outputManifest, sourceManifest, 'The generated hosting manifest must preserve the source configuration.');
  assert.ok(typeof outputManifest.project_id === 'string' && outputManifest.project_id.trim());
  assert.equal(Object.hasOwn(outputManifest, 'static'), false);
}

let verifiedAssets = 0;
async function verify(directory, relative = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || (relative === '' && entry.name === 'server')) continue;
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) { await verify(resolve(directory, entry.name), path); continue; }
    assert.ok(entry.isFile() && clientAssetPath(`/${path}`), `Unexpected client file: ${path}`);
    const response = await worker.fetch(new Request(`https://nextstep.example/${path}`), {});
    assert.equal(response.status, 200, `Embedded asset unavailable: ${path}`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(resolve(directory, entry.name)), `Embedded asset differs from source: ${path}`);
    verifiedAssets++;
  }
}
await verify(dist);
assert.equal((await worker.fetch(new Request('https://nextstep.example/'), {})).status, 200);
for (const path of ['/missing', '/api/unknown', '/server/index.js', '/.openai/hosting.json', '/signin-with-chatgpt', '/callback']) {
  assert.equal((await worker.fetch(new Request(`https://nextstep.example${path}`), {})).status, 404);
}
const endpoint = 'https://nextstep.example/api/reference-workspace';
assert.equal((await worker.fetch(new Request(endpoint), {})).status, 204);
const sample = { version: 1, revision: 'synthetic-validation', historyStart: '2027-01-01', historyEnd: '2027-01-03', data: { type: 'nextstep-grade-import', version: 1, assignments: [] } };
const encoded = gzipSync(JSON.stringify(sample)).toString('base64');
const env = { NEXTSTEP_OWNER_EMAIL: 'owner@example.test', NEXTSTEP_REFERENCE_PARTS: '1', NEXTSTEP_REFERENCE_B64_0: encoded };
assert.equal((await worker.fetch(new Request(endpoint), env)).status, 401);
assert.equal((await worker.fetch(new Request(endpoint, { headers: { 'oai-authenticated-user-id': 'other', 'oai-authenticated-user-email': 'other@example.test' } }), env)).status, 403);
const authorized = await worker.fetch(new Request(endpoint, { headers: { 'oai-authenticated-user-id': 'owner-id', 'oai-authenticated-user-email': 'owner@example.test' } }), env);
assert.equal(authorized.status, 200);
assert.equal(authorized.headers.get('Cache-Control'), 'no-store');
assert.deepEqual(await authorized.json(), sample);
console.log(`Validated Worker fetch, owner authorization, and ${verifiedAssets} byte-matched client assets.`);
