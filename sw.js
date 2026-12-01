// Bump this version whenever a deployed shell asset changes.
const VERSION = '22';
const scope = new URL(self.registration.scope);
const cachePrefix = `pocketpilot-shell:${encodeURIComponent(scope.href)}:`;
const cacheName = cachePrefix + VERSION;
const shell = new URL('index.html', scope).href;
const assets = new Set([
  'index.html',
  'styles.css',
  'app.js',
  'excel-ui.js',
  'excel-report.js',
  'vendor/exceljs.min.js',
  'vendor/exceljs-LICENSE.txt',
  'cloud-sync.js',
  'cloud-ui.js',
  'auth-bootstrap.js',
  'profile.js',
  'vendor/supabase.js',
  'vendor/supabase-LICENSE.txt',
  'finance.js',
  'ledger-model.js',
  'workspace-ui.js',
  'help-ui.js',
  'backup.js',
  'reports.js',
  'analytics.js',
  'appearance.js',
  'pwa.js',
  'manifest.webmanifest',
  'icons/favicon.png',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'fonts/SpaceGrotesk.ttf',
  'fonts/SpaceGrotesk-OFL.txt',
  'fonts/PlusJakartaSans.ttf',
  'fonts/PlusJakartaSans-OFL.txt',
  'icons/ui.svg',
  'icons/wallet-logo.svg',
].map((path) => new URL(path, scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    if (self.registration.active && await cache.match(scope.href)) {
      throw new Error('Bump the PocketPilot cache version before updating the shell.');
    }
    // Static hosts may redirect index.html. Fetch the canonical scope URL for the shell.
    await cache.addAll([...assets].map((url) => new Request(url === shell ? scope.href : url,
      { cache: 'reload', redirect: 'error' })));
    // Older visitors can have an installed shell without a saved ledger.
    if (self.registration.active || (await caches.keys()).some((key) => key.startsWith(cachePrefix) && key !== cacheName)) {
      await cache.put(new URL('.pocketpilot-returning', scope).href, new Response('returning'));
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'APPLY_UPDATE' && event.source?.url?.startsWith(scope.href)) {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url = request.url;
  if (request.mode === 'navigate') {
    const page = new URL(url);
    page.search = '';
    if (page.href !== scope.href && page.href !== shell) return;
    url = shell;
  }
  if (!assets.has(url)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(url === shell ? scope.href : url)) ?? fetch(request);
  })());
});
