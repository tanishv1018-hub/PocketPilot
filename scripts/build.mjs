import { copyFile, lstat, mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCloudConfig } from '../auth-bootstrap.js';

const root = fileURLToPath(new URL('../', import.meta.url));
// Static hosts can serve legal documents at extensionless URLs. Keep them outside the shell cache.
export const publicDocuments = Object.freeze(['privacy.html', 'terms.html']);

export function validateCloudConfig(html) {
  const project = html.match(/<meta name="pocketpilot-supabase-url" content="([^"]*)">/)?.[1];
  const key = html.match(/<meta name="pocketpilot-supabase-key" content="([^"]*)">/)?.[1];
  const connectSources = html.match(/\bconnect-src ([^;]+);/)?.[1].trim().split(/\s+/);
  const config = readCloudConfig(project, key);
  if ((project !== '' || key !== '') && !config) {
    throw new Error('Cloud sync needs an HTTPS project origin and a browser publishable key.');
  }
  const expected = config ? ["'self'", config.project] : ["'self'"];
  if (connectSources?.length !== expected.length || expected.some((source) => !connectSources.includes(source))) {
    throw new Error('The connect-src policy must list only self and the configured Supabase origin.');
  }
}

export function publicAssets(source) {
  const list = source.match(/const assets = new Set\(\[\s*([\s\S]*?)\s*\]\.map\(/)?.[1];
  if (!list) throw new Error('Cannot find the service worker asset allowlist.');
  const entries = list.split(/\r?\n/).map((line) => {
    const name = line.match(/^\s*'([\w-]+(?:\/[\w-]+)*[\w.-]*\.[\w]+)',\s*$/)?.[1];
    if (!name || name.includes('..') || name === 'sw.js' ||
        (name.includes('/') && !/^(icons|fonts|vendor)\//.test(name)) || publicDocuments.includes(name)) {
      throw new Error('Unexpected entry in the service worker asset allowlist.');
    }
    return name;
  });
  if (new Set(entries).size !== entries.length || !entries.includes('index.html')) {
    throw new Error('The service worker asset allowlist contains duplicates or lacks index.html.');
  }
  return [...entries, ...publicDocuments, 'sw.js', '_headers'];
}

async function inspectDirectory(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const item of entries) {
    const relative = prefix + item.name;
    if (item.isFile()) files.push(relative);
    else if (item.isDirectory()) files.push(...await inspectDirectory(path.join(directory, item.name), relative + '/'));
    else throw new Error(`Unexpected link or special file in build output: ${relative}`);
  }
  return files;
}

export async function build() {
  const output = path.join(root, 'dist');
  const sourceRoot = await realpath(root);
  validateCloudConfig(await readFile(path.join(root, 'index.html'), 'utf8'));
  const entries = publicAssets(await readFile(path.join(root, 'sw.js'), 'utf8'));
  await mkdir(output, { recursive: true });
  if (!(await lstat(output)).isDirectory()) throw new Error('dist must be a regular directory.');
  const unexpected = (await inspectDirectory(output)).filter((file) => !entries.includes(file));
  if (unexpected.length) throw new Error(`Unexpected files in dist. Move them out before building: ${unexpected.join(', ')}`);
  for (const entry of entries) {
    const source = path.join(root, entry === '_headers' ? 'deploy/_headers' : entry);
    if (!(await lstat(source)).isFile()) throw new Error(`Expected a regular source file: ${entry}`);
    const resolved = path.relative(sourceRoot, await realpath(source));
    if (resolved.startsWith('..') || path.isAbsolute(resolved)) throw new Error(`Asset resolves outside the project: ${entry}`);
    const destination = path.join(output, entry);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
  return entries.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(`Packaged ${await build()} approved files in dist/.`);
}
