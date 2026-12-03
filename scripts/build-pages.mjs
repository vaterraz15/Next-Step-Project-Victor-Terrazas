import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));
export const DEFAULT_SOURCE = resolve(projectRoot, 'dist');
export const DEFAULT_OUTPUT = resolve(projectRoot, '_site');
const ROOT_FILES = ['index.html', 'app.mjs', 'styles.css', 'favicon.svg'];
const VENDOR_FILES = [
  'ical.mjs', 'ical-LICENSE.txt',
  'jszip.min.js', 'jszip-LICENSE.txt', 'pako-LICENSE.txt',
  'lucide.min.js', 'lucide-LICENSE.txt',
  'pdf.mjs', 'pdf.worker.mjs', 'pdfjs-dist-LICENSE.txt',
];
const REFERENCE_MARKER = "/* NEXTSTEP_REFERENCE_ENDPOINT */ '/api/reference-workspace'";
const PROJECT_MARKER = '/* NEXTSTEP_PROJECT_CALENDAR */ false';

export function pagesHostingModule(source) {
  if (source.split(REFERENCE_MARKER).length !== 2) {
    throw new Error('The hosting module must declare exactly one reference endpoint marker.');
  }
  if (source.split(PROJECT_MARKER).length !== 2) {
    throw new Error('The hosting module must declare exactly one public project marker.');
  }
  return source.replace(REFERENCE_MARKER, '/* NEXTSTEP_REFERENCE_ENDPOINT */ null')
    .replace(PROJECT_MARKER, '/* NEXTSTEP_PROJECT_CALENDAR */ true');
}

async function requireRegularFile(path) {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`Public assets must be regular files: ${path}`);
}

/** An explicit public asset list keeps server output and local records out. */
export async function publicAssetPaths(sourceRoot = DEFAULT_SOURCE) {
  const source = resolve(sourceRoot);
  for (const directory of [source, resolve(source, 'lib'), resolve(source, 'vendor')]) {
    const entry = await lstat(directory);
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error(`Public asset directory is invalid: ${directory}`);
  }
  const modules = (await readdir(resolve(source, 'lib'), { withFileTypes: true }))
    .filter(entry => !entry.name.startsWith('.') && entry.name.endsWith('.mjs'))
    .map(entry => `lib/${entry.name}`);
  const paths = [...ROOT_FILES, ...modules, ...VENDOR_FILES.map(name => `vendor/${name}`)].sort();
  if (!paths.includes('lib/hosting.mjs')) throw new Error('The client hosting configuration is missing.');
  for (const path of paths) await requireRegularFile(resolve(source, path));
  return paths;
}

export async function buildPages({ sourceRoot = DEFAULT_SOURCE, outputRoot = DEFAULT_OUTPUT } = {}) {
  const source = resolve(sourceRoot), output = resolve(outputRoot);
  if (source === output || source.startsWith(output + sep) || output.startsWith(source + sep)) {
    throw new Error('Pages output must not replace, contain, or sit inside the source directory.');
  }
  // Validate the allowlist and static configuration before replacing old output.
  const paths = await publicAssetPaths(source);
  const hosting = pagesHostingModule(await readFile(resolve(source, 'lib/hosting.mjs'), 'utf8'));
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  for (const path of paths) {
    const destination = resolve(output, path);
    await mkdir(dirname(destination), { recursive: true });
    if (path === 'lib/hosting.mjs') await writeFile(destination, hosting);
    else await copyFile(resolve(source, path), destination);
  }
  await writeFile(resolve(output, '.nojekyll'), '');
  return { output, assetCount: paths.length, paths: [...paths, '.nojekyll'].sort() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await buildPages();
  console.log(`Built GitHub Pages site with ${result.assetCount} client assets in _site/.`);
  console.log('Static hosting: the public project calendar is enabled, owner-reference requests are disabled, and no server or deployment metadata is included.');
}
