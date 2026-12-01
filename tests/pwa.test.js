import test from 'node:test';
import { publicAssets, publicDocuments } from '../scripts/build.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const root = new URL('../', import.meta.url);
const scope = 'https://example.test/Pocket-Pilot/';
const prefix = `pocketpilot-shell:${encodeURIComponent(scope)}:`;
const file = (name) => readFile(new URL(name, root));
const script = String(await file('sw.js'));

function workerFixture({ failAsset } = {}) {
  const events = new Map();
  const stores = new Map();
  const fetched = [];
  let skipped = 0;
  let claimed = 0;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async addAll(requests) {
          if (requests.some((request) => request.url.endsWith(failAsset))) throw Error('Asset unavailable');
          for (const request of requests) {
            assert.equal(request.cache, 'reload');
            assert.equal(request.redirect, 'error');
            store.set(request.url, request.url);
          }
        },
        async match(url) { return store.get(url); },
        async put(url, response) { store.set(url, response); },
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
  };
  const self = {
    registration: { scope },
    clients: { async claim() { claimed++; } },
    async skipWaiting() { skipped++; },
    addEventListener(name, listener) { events.set(name, listener); },
  };
  runInNewContext(script, {
    self, caches, URL, Request, Response,
    async fetch(request) { fetched.push(request.url); return 'network'; },
  });
  function dispatch(name, properties = {}) {
    let promise;
    const capture = (value) => { promise = value; };
    events.get(name)({ ...properties, waitUntil: capture, respondWith: capture });
    return promise;
  }
  return { dispatch, caches, stores, fetched, registration: self.registration, claimed: () => claimed, skipped: () => skipped };
}

test('primes the repository-subpath shell and serves offline navigation and assets', async () => {
  const worker = workerFixture();
  await worker.dispatch('install');
  assert.equal(worker.skipped(), 0);
  assert.equal(await worker.dispatch('fetch', {
    request: { url: scope + '?launch=home', method: 'GET', mode: 'navigate' },
  }), scope);
  assert.equal(await worker.dispatch('fetch', {
    request: { url: scope + 'analytics.js', method: 'GET', mode: 'cors' },
  }), scope + 'analytics.js');
  assert.deepEqual(worker.fetched, []);
  for (const request of [
    { url: scope + 'private.json', method: 'GET', mode: 'cors' },
    { url: scope + 'app.js', method: 'POST', mode: 'cors' },
    { url: 'https://example.test/other/', method: 'GET', mode: 'navigate' },
    { url: scope + 'missing.html', method: 'GET', mode: 'navigate' },
  ]) assert.equal(worker.dispatch('fetch', { request }), undefined);
});

test('canonical shell avoids a host redirect for index.html', async () => {
  const worker = workerFixture({ failAsset: 'index.html' });
  await worker.dispatch('install');
  assert.equal(await worker.dispatch('fetch', {
    request: { url: scope + 'index.html?launch=home', method: 'GET', mode: 'navigate' },
  }), scope);
  assert.deepEqual(worker.fetched, []);
});

test('keeps the current cache on a failed installation and cleans only this scope on activation', async () => {
  const worker = workerFixture({ failAsset: 'analytics.js' });
  const previous = prefix + 'previous';
  const sibling = 'pocketpilot-shell:' + encodeURIComponent('https://example.test/other/') + ':1';
  await worker.caches.open(previous);
  await worker.caches.open(sibling);
  await worker.caches.open('unrelated');
  await assert.rejects(worker.dispatch('install'), /Asset unavailable/);
  assert.ok(worker.stores.has(previous));
  assert.equal(worker.claimed(), 0);
  await worker.dispatch('activate');
  assert.equal(worker.stores.has(previous), false);
  assert.ok(worker.stores.has(sibling));
  assert.ok(worker.stores.has('unrelated'));
  assert.equal(worker.claimed(), 1);
});

test('activates a waiting update only on the scoped app message', async () => {
  const worker = workerFixture();
  worker.dispatch('message', { data: { type: 'UNKNOWN' }, source: { url: scope } });
  worker.dispatch('message', { data: { type: 'APPLY_UPDATE' }, source: { url: 'https://example.test/other/' } });
  assert.equal(worker.skipped(), 0);
  await worker.dispatch('message', { data: { type: 'APPLY_UPDATE' }, source: { url: scope + 'index.html' } });
  assert.equal(worker.skipped(), 1);
});

test('an update cannot overwrite a populated cache with the same version', async () => {
  const worker = workerFixture();
  await worker.dispatch('install');
  const cache = [...worker.stores.values()][0];
  cache.set(scope, 'original shell');
  worker.registration.active = {};
  await assert.rejects(worker.dispatch('install'), /Bump the PocketPilot cache version/);
  assert.equal(cache.get(scope), 'original shell');
});

test('an upgrade retains a returning-visitor hint after removing the old cache', async () => {
  const worker = workerFixture();
  const previous = prefix + '20';
  await worker.caches.open(previous);
  worker.registration.active = {};
  await worker.dispatch('install');
  await worker.dispatch('activate');
  assert.equal(worker.stores.has(previous), false);
  const entry = [...worker.stores.values()][0].get(scope + '.pocketpilot-returning');
  assert.equal(await entry.text(), 'returning');
  assert.equal(worker.dispatch('fetch', {
    request: { url: scope + '.pocketpilot-returning', method: 'GET', mode: 'cors' },
  }), undefined);
});

test('install prompt is optional and only shown when the browser offers it', async () => {
  const windowEvents = new Map();
  const nodes = Object.fromEntries(['installButton', 'updateButton', 'pwaStatus'].map((id) => [id, {
    hidden: true, events: new Map(),
    addEventListener(name, listener) { this.events.set(name, listener); },
  }]));
  runInNewContext(String(await file('pwa.js')), {
    document: { getElementById: (id) => nodes[id] },
    window: { isSecureContext: false, addEventListener(name, listener) { windowEvents.set(name, listener); } },
  });
  assert.equal(nodes.installButton.hidden, true);
  assert.equal(nodes.updateButton.hidden, true);
  let prevented = false;
  let prompts = 0;
  windowEvents.get('beforeinstallprompt')({
    preventDefault() { prevented = true; },
    async prompt() { prompts++; },
  });
  assert.equal(prevented, true);
  assert.equal(nodes.installButton.hidden, false);
  await nodes.installButton.events.get('click')();
  await nodes.installButton.events.get('click')();
  assert.equal(prompts, 1);
  assert.equal(nodes.installButton.hidden, true);
  windowEvents.get('appinstalled')();
  assert.equal(nodes.installButton.hidden, true);
});

test('the app checks for updates when restored or reconnected without applying them automatically', async () => {
  const events = new Map();
  const listen = (name, callback) => events.set(name, callback);
  let now = 100000;
  let updates = 0;
  const register = {
    waiting: null, installing: null, addEventListener() {},
    update: async () => { updates++; },
  };
  const node = { addEventListener() {} };
  const document = { baseURI: scope, visibilityState: 'visible', getElementById: () => node, addEventListener: listen };
  const navigator = { onLine: true, serviceWorker: {
    controller: { scriptURL: scope + 'sw.js' }, register: async () => register, addEventListener: listen,
  } };
  runInNewContext(String(await file('pwa.js')), {
    document, navigator, URL, Date: { now: () => now }, window: { isSecureContext: true, addEventListener: listen },
  });
  await new Promise(setImmediate);
  events.get('online')();
  assert.equal(updates, 0);
  now += 60000;
  document.visibilityState = 'hidden';
  events.get('visibilitychange')();
  assert.equal(updates, 0);
  events.get('pageshow')({ persisted: true });
  assert.equal(updates, 1);
  now += 60000;
  navigator.onLine = false;
  document.visibilityState = 'visible';
  events.get('visibilitychange')();
  assert.equal(updates, 1);
  navigator.onLine = true;
  events.get('online')();
  assert.equal(updates, 2);
  now += 60000;
  register.waiting = {};
  events.get('visibilitychange')();
  assert.equal(updates, 2);
});

test('manifest, precache, module imports and production asset allowlist agree', async () => {
  const worker = workerFixture();
  await worker.dispatch('install');
  const precached = [...worker.stores.values()][0];
  const assetNames = [...precached.keys()].map((url) => url.slice(scope.length) || 'index.html');
  const manifest = JSON.parse(await file('manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  for (const field of ['id', 'start_url', 'scope']) {
    assert.equal(new URL(manifest[field], scope).href, scope);
  }
  const requiredSizes = new Set(['any:192x192', 'any:512x512', 'maskable:192x192', 'maskable:512x512']);
  for (const icon of manifest.icons) {
    assert.ok(requiredSizes.delete(`${icon.purpose}:${icon.sizes}`));
    assert.ok(precacheHas(icon.src));
    const png = await file(icon.src);
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
  }
  assert.equal(requiredSizes.size, 0);
  for (const name of assetNames.filter((name) => name.endsWith('.js'))) {
    for (const [, dependency] of String(await file(name)).matchAll(/from '\.\/([^']+)'/g)) {
      assert.ok(precacheHas(dependency), `${name} imports uncached ${dependency}`);
    }
  }
  for (const [, link] of String(await file('index.html')).matchAll(/(?:href|src)="([^"#]+)"/g)) {
    if (!publicDocuments.includes(link)) assert.ok(precacheHas(link), `Uncached link ${link}`);
  }
  for (const [, asset] of String(await file('styles.css')).matchAll(/url\("([^"]+)"\)/g)) {
    assert.ok(precacheHas(asset), `Uncached style asset ${asset}`);
    if (asset.endsWith('.woff2')) assert.equal((await file(asset)).subarray(0, 4).toString(), 'wOF2');
    if (asset.endsWith('.ttf')) assert.equal((await file(asset)).readUInt32BE(0), 0x00010000);
  }
  assert.ok(precacheHas('icons/ui.svg'));
  assert.ok(precacheHas('icons/wallet-logo.svg'));
  const logo = String(await file('icons/wallet-logo.svg'));
  assert.match(logo, /id="pocketpilot-logo"/);
  assert.match(logo, /stroke-width="4\.5"/);
  assert.match(logo, /<rect x="16" y="26" width="68" height="52" rx="10"\/>/);
  assert.match(logo, /M20 26 L67 15 Q76 13 76 26/);
  assert.match(logo, /M84 43 H62 Q53 43 53 52 Q53 61 62 61 H84/);
  assert.match(logo, /<circle cx="64" cy="52" r="2" fill="currentColor"\/>/);
  assert.deepEqual(publicAssets(String(await file('sw.js'))).sort(),
    [...assetNames, ...publicDocuments, 'sw.js', '_headers'].sort());

  function precacheHas(path) { return precached.has(new URL(path === 'index.html' ? './' : path, scope).href); }
});

test('public legal pages are packaged without interfering with Cloudflare redirects or the shell cache', async () => {
  const worker = workerFixture();
  const index = String(await file('index.html'));
  await worker.dispatch('install');
  for (const [name, title] of [['privacy', 'Privacy Policy'], ['terms', 'Terms of Service']]) {
    const document = `${name}.html`;
    assert.ok(publicAssets(script).includes(document));
    assert.match(String(await file(document)), new RegExp(`<h1>${title}</h1>`));
    assert.equal(index.split(`href="${document}"`).length - 1, 2);
    for (const route of [name, document]) {
      assert.equal(worker.dispatch('fetch', {
        request: { url: scope + route, method: 'GET', mode: 'navigate' },
      }), undefined);
    }
  }
});
