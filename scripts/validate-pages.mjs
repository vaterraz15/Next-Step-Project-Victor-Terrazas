import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_OUTPUT, DEFAULT_SOURCE, pagesHostingModule, publicAssetPaths } from './build-pages.mjs';

export const DEFAULT_BASE_PATH = '/Next-Step-Project-Victor-Terrazas/';

async function artifactFiles(directory, relative = '') {
  const paths = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    assert.equal(entry.isSymbolicLink(), false, `A Pages artifact must not contain symlinks: ${path}`);
    if (entry.isDirectory()) paths.push(...await artifactFiles(resolve(directory, entry.name), path));
    else {
      assert.ok(entry.isFile(), `Unexpected artifact entry: ${path}`);
      paths.push(path);
    }
  }
  return paths.sort();
}

/** Resolve actual HTML/module references against a project Pages subpath. */
export async function validatePages({
  sourceRoot = DEFAULT_SOURCE, outputRoot = DEFAULT_OUTPUT, basePath = DEFAULT_BASE_PATH,
} = {}) {
  assert.match(basePath, /^\/(?:[^?#]+\/)?$/, 'Use an absolute site path ending in a slash.');
  const source = resolve(sourceRoot), output = resolve(outputRoot);
  const paths = await publicAssetPaths(source);
  const expected = [...paths, '.nojekyll'].sort();
  assert.deepEqual(await artifactFiles(output), expected, 'Pages must contain only the public client allowlist and .nojekyll.');
  const assetSet = new Set(paths);
  let references = 0;
  for (const path of paths) {
    const original = await readFile(resolve(source, path));
    const expectedBytes = path === 'lib/hosting.mjs' ? Buffer.from(pagesHostingModule(original.toString('utf8'))) : original;
    assert.deepEqual(await readFile(resolve(output, path)), expectedBytes, `Published asset differs from its expected source: ${path}`);
  }
  assert.equal((await readFile(resolve(output, '.nojekyll'))).length, 0);
  const base = new URL(basePath, 'https://pages.example');
  function checkReference(specifier, from) {
    if (specifier.startsWith('#') || /^(?:https?:|data:|blob:|mailto:)/.test(specifier)) return;
    const resolved = new URL(specifier, new URL(from, base));
    assert.equal(resolved.origin, base.origin, `An asset changed origin: ${from} -> ${specifier}`);
    assert.ok(resolved.pathname.startsWith(base.pathname), `An asset escapes the Pages project path: ${from} -> ${specifier}`);
    const path = decodeURIComponent(resolved.pathname.slice(base.pathname.length));
    assert.ok(assetSet.has(path), `A referenced Pages asset is missing: ${from} -> ${specifier}`);
    references++;
  }
  const html = await readFile(resolve(output, 'index.html'), 'utf8');
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*(["'])(.*?)\1/g)) checkReference(match[2], 'index.html');
  for (const path of paths.filter(path => path === 'app.mjs' || path.startsWith('lib/') && path.endsWith('.mjs'))) {
    const text = await readFile(resolve(output, path), 'utf8');
    for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)(["'])([^"']+)\1/g)) checkReference(match[2], path);
    for (const match of text.matchAll(/new URL\(\s*(["'])([^"']+)\1\s*,\s*import\.meta\.url/g)) checkReference(match[2], path);
  }
  const hostingBytes = await readFile(resolve(output, 'lib/hosting.mjs'));
  const moduleUrl = pathToFileURL(resolve(output, 'lib/hosting.mjs'));
  moduleUrl.searchParams.set('revision', createHash('sha256').update(hostingBytes).digest('hex'));
  const hosting = await import(moduleUrl.href);
  assert.equal(hosting.REFERENCE_ENDPOINT, null, 'GitHub Pages must not enable the private owner endpoint.');
  assert.equal(hosting.PROJECT_CALENDAR_ENABLED, true, 'GitHub Pages must enable the approved public project calendar.');
  let called = false;
  const result = await hosting.requestReferenceWorkspace({ fetchImpl() { called = true; throw new Error('Unexpected reference request'); } });
  assert.equal(result, null);
  assert.equal(called, false, 'Static startup must not request an unavailable owner API.');
  return { assetCount: paths.length, referenceCount: references, basePath };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await validatePages();
  console.log(`Validated ${result.assetCount} Pages assets and ${result.referenceCount} relative asset references under ${result.basePath}.`);
  console.log('Confirmed the public project calendar is enabled and private reference loading makes no network request.');
}
