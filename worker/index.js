/* Client assets are injected here by scripts/build-worker.mjs. No personal data belongs in this map. */
const STATIC_ASSETS = /* NEXTSTEP_STATIC_ASSETS */ Object.freeze({});

export const MAX_REFERENCE_BYTES = 2 * 1024 * 1024;
const MAX_PARTS = 1024;
const MAX_PART_LENGTH = 3000;
const API_PATH = '/api/reference-workspace';

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self' blob:", "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'self'", "form-action 'self'",
].join('; ');

export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
});

export function securityHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow, nosnippet',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    ...extra,
  };
}

function privateHeaders(extra = {}) {
  return securityHeaders({ 'Cache-Control': 'no-store', Vary: 'Cookie', ...extra });
}

export function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: privateHeaders({ 'Content-Type': 'application/json; charset=utf-8' }) });
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const instant = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value;
}

/** Structural checks only. The client validates grade and planning records before merging. */
export function validateReferenceWorkspace(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1) {
    throw new TypeError('Reference workspace must be a version 1 object.');
  }
  if (typeof value.revision !== 'string' || !value.revision.trim() || value.revision.length > 200) {
    throw new TypeError('Reference workspace needs a bounded revision.');
  }
  if (!validDate(value.historyStart) || !validDate(value.historyEnd) || value.historyEnd < value.historyStart) {
    throw new TypeError('Reference workspace needs a valid history interval.');
  }
  if (!value.data || typeof value.data !== 'object' || Array.isArray(value.data)) {
    throw new TypeError('Reference workspace data must be an object.');
  }
  return value;
}

function decodeBase64(encoded) {
  if (!encoded || encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new TypeError('Invalid encoded data.');
  }
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function readReference(env, count) {
  const parts = [];
  for (let index = 0; index < count; index++) {
    const value = env[`NEXTSTEP_REFERENCE_B64_${index}`];
    if (typeof value !== 'string' || !value.length || value.length > MAX_PART_LENGTH) throw new TypeError('Reference part is unavailable.');
    parts.push(value);
  }
  const bytes = decodeBase64(parts.join(''));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_REFERENCE_BYTES) {
        await reader.cancel();
        throw new RangeError('Reference workspace is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const expanded = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { expanded.set(chunk, offset); offset += chunk.byteLength; }
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(expanded));
  return validateReferenceWorkspace(parsed);
}

async function referenceResponse(request, env) {
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: privateHeaders({ Allow: 'GET' }) });
  }
  const configured = env?.NEXTSTEP_REFERENCE_PARTS;
  if (configured === undefined || configured === null || configured === '' || configured === '0' || configured === 0) {
    return new Response(null, { status: 204, headers: privateHeaders() });
  }
  // Sites dispatch supplies these headers after authenticating the visitor.
  // A service-access bearer alone supplies no visitor identity and is insufficient.
  const userId = request.headers.get('oai-authenticated-user-id')?.trim();
  const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  if (!userId || !email) return jsonResponse({ error: 'Sign in to access this workspace.' }, 401);
  const owner = typeof env.NEXTSTEP_OWNER_EMAIL === 'string' ? env.NEXTSTEP_OWNER_EMAIL.trim().toLowerCase() : '';
  if (!owner) return jsonResponse({ error: 'Saved workspace is temporarily unavailable.' }, 503);
  if (email !== owner) return jsonResponse({ error: 'This saved workspace belongs to its owner.' }, 403);
  if (!/^[1-9]\d{0,3}$/.test(String(configured))) return jsonResponse({ error: 'Saved workspace is temporarily unavailable.' }, 503);
  const count = Number(configured);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PARTS) return jsonResponse({ error: 'Saved workspace is temporarily unavailable.' }, 503);
  try {
    return jsonResponse(await readReference(env, count));
  } catch {
    // No values, source records, or decoder errors are exposed or logged.
    return jsonResponse({ error: 'Saved workspace is temporarily unavailable.' }, 503);
  }
}

/** Only exact generated client asset paths are served. Unknown routes never become HTML. */
export function clientAssetPath(pathname) {
  let path;
  try { path = decodeURIComponent(pathname); } catch { return null; }
  if (path === '/') return '/index.html';
  if (!path.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(path)) return null;
  const segments = path.slice(1).split('/');
  if (segments.some(segment => !segment || segment.startsWith('.')) || segments[0] === 'server') return null;
  const suffix = /\.[a-z0-9]+$/i.exec(path)?.[0].toLowerCase();
  return suffix && Object.hasOwn(MIME_TYPES, suffix) ? path : null;
}

/** Asset resolver functions are for the local dev server; production uses the embedded map. */
export function createWorker(assets = {}) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      if (url.pathname === API_PATH) return referenceResponse(request, env);
      if (!['GET', 'HEAD'].includes(request.method)) {
        return new Response('Method not allowed', { status: 405, headers: securityHeaders({ Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }) });
      }
      const path = clientAssetPath(url.pathname);
      const asset = path ? (typeof assets === 'function' ? await assets(path) : Object.hasOwn(assets, path) ? assets[path] : undefined) : undefined;
      if (!asset) return new Response(request.method === 'HEAD' ? null : 'Not found', { status: 404, headers: securityHeaders({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }) });
      const headers = securityHeaders({ 'Content-Type': asset.type, 'Cache-Control': 'private, max-age=0, must-revalidate',
        'Content-Length': String(asset.size), ...(asset.etag ? { ETag: asset.etag } : {}) });
      const matches = request.headers.get('If-None-Match')?.split(',').map(value => value.trim());
      if (asset.etag && (matches?.includes(asset.etag) || matches?.includes('*'))) return new Response(null, { status: 304, headers });
      return new Response(request.method === 'HEAD' ? null : asset.size === 0 ? new Uint8Array() : decodeBase64(asset.body), { headers });
    },
  };
}

export default createWorker(STATIC_ASSETS);
