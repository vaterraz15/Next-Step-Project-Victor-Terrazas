import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { buildPages, DEFAULT_SOURCE, publicAssetPaths } from '../scripts/build-pages.mjs';
import { DEFAULT_BASE_PATH, validatePages } from '../scripts/validate-pages.mjs';
import { PROJECT_CALENDAR_ENABLED, REFERENCE_ENDPOINT, requestReferenceWorkspace } from '../dist/lib/hosting.mjs';

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'nextstep-pages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceRoot = resolve(root, 'dist'), outputRoot = resolve(root, '_site');
  for (const path of await publicAssetPaths(DEFAULT_SOURCE)) {
    await mkdir(dirname(resolve(sourceRoot, path)), { recursive: true });
    await copyFile(resolve(DEFAULT_SOURCE, path), resolve(sourceRoot, path));
  }
  return { root, sourceRoot, outputRoot };
}

test('Worker reference requests preserve their path, credentials, and response', async () => {
  const signal = new AbortController().signal;
  const expected = new Response(null, { status: 401 });
  let request;
  const response = await requestReferenceWorkspace({ signal, fetchImpl(path, options) { request = { path, options }; return expected; } });
  assert.equal(REFERENCE_ENDPOINT, '/api/reference-workspace');
  assert.equal(PROJECT_CALENDAR_ENABLED, false);
  assert.equal(response, expected);
  assert.equal(request.path, REFERENCE_ENDPOINT);
  assert.equal(request.options.credentials, 'same-origin');
  assert.equal(request.options.cache, 'no-store');
  assert.deepEqual(request.options.headers, { Accept: 'application/json' });
  assert.equal(request.options.signal, signal);
});

test('Pages build excludes server metadata and private files, clears stale output, and disables reference fetch', async t => {
  const config = await fixture(t);
  for (const path of ['server/index.js', '.openai/hosting.json', '.preview-reference.json', 'grades.json', 'lib/private.json', 'vendor/private.json']) {
    await mkdir(dirname(resolve(config.sourceRoot, path)), { recursive: true });
    await writeFile(resolve(config.sourceRoot, path), 'SYNTHETIC PRIVATE FIXTURE');
  }
  await mkdir(config.outputRoot, { recursive: true });
  await writeFile(resolve(config.outputRoot, 'stale-private.json'), 'SYNTHETIC STALE FIXTURE');
  const built = await buildPages(config);
  assert.ok(built.paths.includes('.nojekyll'));
  assert.ok(built.paths.includes('vendor/pdf.worker.mjs'));
  assert.ok(built.paths.includes('vendor/pako-LICENSE.txt'));
  const result = await validatePages(config);
  assert.equal(result.assetCount, built.assetCount);
  assert.ok(result.referenceCount > 20);
  for (const path of ['server/index.js', '.openai/hosting.json', '.preview-reference.json', 'grades.json', 'stale-private.json']) {
    await assert.rejects(readFile(resolve(config.outputRoot, path)), { code: 'ENOENT' });
  }
});

test('built HTML, modules, and PDF worker load beneath the GitHub project subpath', async t => {
  const config = await fixture(t);
  const built = await buildPages(config);
  const assets = new Set(built.paths);
  const types = { '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith(DEFAULT_BASE_PATH)) { res.writeHead(404).end(); return; }
    const path = decodeURIComponent(url.pathname.slice(DEFAULT_BASE_PATH.length)) || 'index.html';
    if (!assets.has(path)) { res.writeHead(404).end(); return; }
    const bytes = await readFile(resolve(config.outputRoot, path));
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'text/plain' }).end(bytes);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}${DEFAULT_BASE_PATH}`;
  const page = await fetch(base + '#history');
  assert.equal(page.status, 200);
  const html = await page.text();
  const paths = [...html.matchAll(/\b(?:src|href)\s*=\s*(["'])(\.\/.*?)\1/g)].map(match => match[2]);
  paths.push('./lib/hosting.mjs', './lib/imports.mjs', './vendor/ical.mjs', './vendor/pdf.mjs', './vendor/pdf.worker.mjs');
  for (const path of paths) {
    const response = await fetch(new URL(path, base));
    assert.equal(response.status, 200, path);
    if (/\.m?js$/.test(path)) assert.match(response.headers.get('Content-Type'), /javascript/);
  }
  assert.equal((await fetch(new URL('/api/reference-workspace', base))).status, 404);
  assert.equal((await fetch(new URL('/app.mjs', base))).status, 404);
});

test('Pages validator catches an asset link that escapes the project subpath', async t => {
  const config = await fixture(t);
  const index = resolve(config.sourceRoot, 'index.html');
  await writeFile(index, (await readFile(index, 'utf8')).replace('./styles.css', '/styles.css'));
  await buildPages(config);
  await assert.rejects(validatePages(config), /escapes the Pages project path/);
});

test('Pages build rejects linked assets and cannot delete its source', async t => {
  const config = await fixture(t);
  const icon = resolve(config.sourceRoot, 'favicon.svg');
  await rm(icon);
  await symlink(resolve(config.sourceRoot, 'app.mjs'), icon);
  await assert.rejects(buildPages(config), /regular files/);
  await assert.rejects(buildPages({ sourceRoot: config.sourceRoot, outputRoot: config.sourceRoot }), /must not replace/);
  await assert.rejects(buildPages({ sourceRoot: config.sourceRoot, outputRoot: config.root }), /must not replace/);
  await assert.rejects(buildPages({ sourceRoot: config.sourceRoot, outputRoot: resolve(config.sourceRoot, 'lib') }), /must not replace/);
  assert.ok((await readFile(resolve(config.sourceRoot, 'app.mjs'))).length > 0);
});
