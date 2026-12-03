import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createWorker, MAX_REFERENCE_BYTES, validateReferenceWorkspace } from '../worker/index.js';

const endpoint = 'https://nextstep.example/api/reference-workspace';
const ownerHeaders = { 'oai-authenticated-user-id': 'synthetic-owner-id', 'oai-authenticated-user-email': 'owner@example.test' };
const sample = () => ({ version: 1, revision: 'synthetic-revision-a', historyStart: '2027-01-01', historyEnd: '2027-02-01',
  data: { type: 'nextstep-grade-import', version: 1, year: 2027, timezone: 'UTC', assignments: [{ title: 'Example assignment', course: 'TST101', submissionStatus: 'submitted' }] } });
function configured(payload = sample(), partLength = 3000) {
  const encoded = gzipSync(JSON.stringify(payload)).toString('base64');
  const chunks = encoded.match(new RegExp(`.{1,${partLength}}`, 'g'));
  return { NEXTSTEP_OWNER_EMAIL: 'owner@example.test', NEXTSTEP_REFERENCE_PARTS: String(chunks.length),
    ...Object.fromEntries(chunks.map((chunk, index) => [`NEXTSTEP_REFERENCE_B64_${index}`, chunk])) };
}
const get = (headers = ownerHeaders, url = endpoint, method = 'GET') => new Request(url, { method, headers });
const asset = (text, type) => ({ type, size: Buffer.byteLength(text), etag: '"synthetic-etag"', body: Buffer.from(text).toString('base64') });
const worker = createWorker({ '/index.html': asset('<!doctype html><title>Example</title>', 'text/html; charset=utf-8'),
  '/app.mjs': asset('export const example = true;', 'text/javascript; charset=utf-8'),
  '/empty.txt': asset('', 'text/plain; charset=utf-8') });

test('reference endpoint returns no-store204 when no reference is configured', async () => {
  for (const env of [{}, { NEXTSTEP_REFERENCE_PARTS: '' }, { NEXTSTEP_REFERENCE_PARTS: '0' }]) {
    const response = await worker.fetch(get({}), env);
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Vary'), 'Cookie');
  }
});

test('configured reference requires both platform identity fields and rejects nonowner access', async () => {
  const env = configured();
  for (const headers of [{}, { 'oai-authenticated-user-id': 'owner' }, { 'oai-authenticated-user-email': 'owner@example.test' },
    { Authorization: 'Bearer unrelated-service-token' }, { ...ownerHeaders, 'oai-authenticated-user-id': ' ' }]) {
    const response = await worker.fetch(get(headers), env);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal((await response.text()).includes('Example assignment'), false);
  }
  const response = await worker.fetch(get({ ...ownerHeaders, 'oai-authenticated-user-email': 'other@example.test' }), env);
  assert.equal(response.status, 403);
  assert.equal((await response.text()).includes('Example assignment'), false);
});

test('owner receives the validated wrapper from gzip-base64 parts without shared caching', async () => {
  const response = await worker.fetch(get({ ...ownerHeaders, 'oai-authenticated-user-email': 'OWNER@EXAMPLE.TEST' }), configured(sample(), 37));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), sample());
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Vary'), 'Cookie');
  assert.match(response.headers.get('Content-Type'), /^application\/json/);
  assert.equal(response.headers.has('ETag'), false);
  assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
});

test('reference configuration errors fail closed with no source values or decoder details', async () => {
  const good = configured();
  const variants = [
    { ...good, NEXTSTEP_OWNER_EMAIL: '' }, { ...good, NEXTSTEP_REFERENCE_PARTS: '1025' },
    { ...good, NEXTSTEP_REFERENCE_PARTS: '-1' }, { ...good, NEXTSTEP_REFERENCE_PARTS: '1.0' },
    { ...good, NEXTSTEP_REFERENCE_PARTS: '2' }, { ...good, NEXTSTEP_REFERENCE_B64_0: 'not base64' },
    { ...good, NEXTSTEP_REFERENCE_B64_0: Buffer.from('not gzip').toString('base64') },
    { ...good, NEXTSTEP_REFERENCE_B64_0: 'a'.repeat(3001) },
    configured({ ...sample(), version: 2 }), configured({ ...sample(), revision: '' }),
    configured({ ...sample(), historyStart: '2027-02-30' }), configured({ ...sample(), historyEnd: '2026-12-31' }),
    configured({ ...sample(), data: [] }),
  ];
  for (const env of variants) {
    const response = await worker.fetch(get(), env);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Saved workspace is temporarily unavailable.' });
  }
});

test('oversized gzip expansion is bounded before parsing or returning personal records', async () => {
  const tooLarge = { ...sample(), data: { value: 'x'.repeat(MAX_REFERENCE_BYTES + 1) } };
  const response = await worker.fetch(get(), configured(tooLarge));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Saved workspace is temporarily unavailable.' });
});

test('reference endpoint is GET only and never uses static fallback or conditional cache', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
    const response = await worker.fetch(get(ownerHeaders, endpoint, method), configured());
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'GET');
  }
  const conditional = await worker.fetch(get({ ...ownerHeaders, 'If-None-Match': '*' }), configured());
  assert.equal(conditional.status, 200);
  assert.deepEqual(await conditional.json(), sample());
});

test('static assets have explicit MIME, security policy, conditional validation, and HEAD support', async () => {
  const response = await worker.fetch(new Request('https://nextstep.example/'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^text\/html/);
  assert.match(response.headers.get('Content-Security-Policy'), /style-src 'self' 'unsafe-inline'/);
  assert.match(response.headers.get('Content-Security-Policy'), /worker-src 'self' blob:/);
  assert.match(response.headers.get('Content-Security-Policy'), /connect-src 'self' blob:/);
  assert.match(response.headers.get('X-Robots-Tag'), /noindex/);
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(await response.text(), /<title>Example<\/title>/);
  const head = await worker.fetch(new Request('https://nextstep.example/app.mjs', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.match(head.headers.get('Content-Type'), /^text\/javascript/);
  assert.equal(await head.text(), '');
  const unchanged = await worker.fetch(new Request('https://nextstep.example/app.mjs', { headers: { 'If-None-Match': '"synthetic-etag"' } }));
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), '');
  const empty = await worker.fetch(new Request('https://nextstep.example/empty.txt'));
  assert.equal(empty.status, 200);
  assert.equal(await empty.text(), '');
});

test('unknown, hidden, API, and platform sign-in routes cannot fall through to the app', async () => {
  for (const path of ['/unknown', '/api/unknown', '/api/reference-workspace/extra', '/.preview-reference.json',
    '/.env', '/.openai/hosting.json', '/server/index.js', '/%2eenv', '/bad%00name.txt',
    '/signin-with-chatgpt', '/signout-with-chatgpt', '/callback']) {
    const response = await worker.fetch(new Request(`https://nextstep.example${path}`), configured());
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(await response.text(), /<title>|Example assignment/);
  }
  const write = await worker.fetch(new Request('https://nextstep.example/app.mjs', { method: 'POST' }));
  assert.equal(write.status, 405);
  assert.equal(write.headers.get('Allow'), 'GET, HEAD');
});

test('reference wrapper validation preserves the original data without fabricating a revision or history range', () => {
  const value = sample();
  assert.equal(validateReferenceWorkspace(value), value);
  assert.throws(() => validateReferenceWorkspace({ ...value, revision: ' ' }), /revision/);
  assert.throws(() => validateReferenceWorkspace({ ...value, historyEnd: null }), /history interval/);
  assert.throws(() => validateReferenceWorkspace({ ...value, data: null }), /data/);
});
