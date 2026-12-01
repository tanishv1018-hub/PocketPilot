import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publicAssets, validateCloudConfig } from '../scripts/build.mjs';

const worker = (...entries) => `const assets = new Set([\n${entries.map((name) => `  '${name}',`).join('\n')}\n].map(`;

test('cloud configuration accepts only a publishable key and a matching restricted CSP', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const origin = 'https://cloud.example.test';
  const config = html
    .replace(/name="pocketpilot-supabase-url" content="[^"]*"/, `name="pocketpilot-supabase-url" content="${origin}"`)
    .replace(/name="pocketpilot-supabase-key" content="[^"]*"/, 'name="pocketpilot-supabase-key" content="sb_publishable_fixture"');
  const matching = config.replace(/connect-src [^;]+;/, `connect-src 'self' ${origin};`);
  assert.doesNotThrow(() => validateCloudConfig(matching));
  assert.throws(() => validateCloudConfig(config.replace(/connect-src [^;]+;/, "connect-src 'self';")), /connect-src/);
  assert.throws(() => validateCloudConfig(matching.replace(origin + ';', origin + ' *;')), /connect-src/);
  assert.throws(() => validateCloudConfig(matching.replace('sb_publishable_fixture', 'privileged-fixture')), /publishable key/);
  assert.throws(() => validateCloudConfig(matching.replace(origin + '"', origin + '/path"')), /project origin/);
});

test('release packaging rejects traversal, duplicate and development assets', () => {
  for (const entry of ['../index.html', 'vendor/../private.json', 'tests/finance.js', 'sw.js', 'privacy.html']) {
    assert.throws(() => publicAssets(worker('index.html', entry)), /Unexpected entry/);
  }
  assert.throws(() => publicAssets(worker('index.html', 'index.html')), /duplicates/);
  assert.deepEqual(publicAssets(worker('index.html', 'vendor/client.js')),
    ['index.html', 'vendor/client.js', 'privacy.html', 'terms.html', 'sw.js', '_headers']);
});

test('a fresh production build emits both legal pages alongside the app shell', async (t) => {
  const root = new URL('../', import.meta.url);
  const fixture = await mkdtemp(path.join(tmpdir(), 'pocketpilot-build-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const assets = publicAssets(await readFile(new URL('sw.js', root), 'utf8'));
  const sources = assets.map((name) => name === '_headers' ? 'deploy/_headers' : name);
  for (const name of [...sources, 'scripts/build.mjs']) {
    const target = path.join(fixture, name);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(new URL(name, root), target);
  }

  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: fixture });

  const output = (name) => readFile(path.join(fixture, 'dist', name), 'utf8');
  const app = await output('index.html');
  for (const [name, title] of [['privacy.html', 'Privacy Policy'], ['terms.html', 'Terms of Service']]) {
    const page = await output(name);
    assert.equal(page, await readFile(new URL(name, root), 'utf8'));
    assert.ok(page.includes(`<h1>${title}</h1>`));
    assert.ok(app.includes(`href="${name}"`));
  }
});
