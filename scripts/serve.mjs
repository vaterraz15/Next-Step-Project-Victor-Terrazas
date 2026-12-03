import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker, jsonResponse, MAX_REFERENCE_BYTES, MIME_TYPES, securityHeaders, validateReferenceWorkspace } from '../worker/index.js';

const project = resolve(fileURLToPath(new URL('../', import.meta.url)));
const root = resolve(project, 'dist');
const options = {};
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  const argument = args[index];
  if (argument === '--strictPort' || argument === '--strict-port') { options.strictPort = true; continue; }
  const match = /^--(host|port)(?:=(.*))?$/.exec(argument);
  if (!match) throw new Error(`Unsupported development-server option: ${argument}`);
  const value = match[2] ?? args[++index];
  if (!value || value.startsWith('--')) throw new Error(`${match[1]} needs a value.`);
  options[match[1]] = value;
}
const port = Number(options.port ?? process.env.PORT ?? process.env.SITES_PREVIEW_PORT ?? 3000);
const host = options.host || process.env.HOST || '127.0.0.1';
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Choose a valid local server port.');
const worker = createWorker(async pathname => {
  try {
    const path = await realpath(resolve(root, `.${pathname}`));
    if (!path.startsWith(root + sep) || !(await stat(path)).isFile()) return undefined;
    const content = await readFile(path);
    return { type: MIME_TYPES[extname(path).toLowerCase()], size: content.length,
      etag: `"${createHash('sha256').update(content).digest('hex')}"`, body: content.toString('base64') };
  } catch { return undefined; }
});

async function previewReference(request) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: securityHeaders({ Allow: 'GET', 'Cache-Control': 'no-store' }) });
  try {
    // Local QA only. This ignored file is never read by the production Worker or build.
    const path = resolve(project, '.preview-reference.json');
    if ((await stat(path)).size > MAX_REFERENCE_BYTES) throw new Error('Preview reference is too large.');
    const value = validateReferenceWorkspace(JSON.parse(await readFile(path, 'utf8')));
    return jsonResponse(value);
  } catch (error) {
    if (error.code === 'ENOENT') return new Response(null, { status: 204, headers: securityHeaders({ 'Cache-Control': 'no-store', Vary: 'Cookie' }) });
    return jsonResponse({ error: 'Local preview reference is unavailable.' }, 503);
  }
}

const server = createServer(async (req, res) => {
  try {
    const request = new Request(new URL(req.url, 'http://localhost'), { method: req.method, headers: req.headers });
    const response = new URL(request.url).pathname === '/api/reference-workspace'
      ? await previewReference(request) : await worker.fetch(request, {});
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500, securityHeaders({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }));
    res.end('Local preview could not serve this request.');
  }
});
// A busy requested port always fails; never silently select a different preview port.
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `The requested preview port ${port} is already in use.` : `The preview server could not start (${error.code || 'unknown error'}).`);
  process.exitCode = 1;
});
server.listen(port, host, () => console.log(`NextStep is available at http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}`));
