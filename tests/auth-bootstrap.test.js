import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { accountFetch, initializeAuth, readAuthCallback, readCloudConfig } from '../auth-bootstrap.js';

const site = 'https://example.test/Pocket-Pilot/';
const session = { user: { id: 'one', user_metadata: { full_name: 'Test Pilot' } } };

test('callback exchanges exactly once and preserves unrelated URL parameters', async () => {
  const callback = readAuthCallback(site + '?code=example&view=ledger#history');
  assert.equal(callback.cleanURL, site + '?view=ledger#history');
  const calls = [];
  const result = await initializeAuth({
    async exchangeCodeForSession(code) { calls.push(code); return { data: { session } }; },
    getSession() { throw Error('Unexpected session read during exchange'); },
  }, callback);
  assert.deepEqual(calls, ['example']);
  assert.deepEqual(result, { event: 'SIGNED_IN', session });
});

test('missing PKCE verifier is actionable and does not fall back to guest session restoration', async () => {
  await assert.rejects(initializeAuth({
    async exchangeCodeForSession() { return { error: { code: 'pkce_code_verifier_not_found' } }; },
    getSession() { throw Error('Unexpected restore'); },
  }, readAuthCallback(site + '?code=example')), /same address/);
});

test('handles provider errors in fragments and never exchanges their codes', async () => {
  const callback = readAuthCallback(site + '?view=ledger#code=example&error=access_denied');
  assert.equal(callback.cleanURL, site + '?view=ledger');
  await assert.rejects(initializeAuth({}, callback), /canceled/);
});

test('restores saved sessions and preserves recovery routing after a PKCE exchange', async () => {
  assert.deepEqual(await initializeAuth({ async getSession() { return { data: { session } }; } },
    readAuthCallback(site)), { event: 'INITIAL_SESSION', session });
  assert.deepEqual(await initializeAuth({
    async exchangeCodeForSession() { return { data: { session, redirectType: 'PASSWORD_RECOVERY' } }; },
  }, readAuthCallback(site + '?code=recovery')), { event: 'PASSWORD_RECOVERY', session });
});

test('a stalled token refresh aborts without changing other auth requests', async (t) => {
  const token = 'https://example.test/auth/v1/token';
  let deadline;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    assert.equal(delay, 12000);
    deadline = callback;
    return 12;
  });
  const clear = t.mock.method(globalThis, 'clearTimeout', () => {});
  t.mock.method(globalThis, 'fetch', (input, init) => {
    assert.equal(init.cache, 'no-store');
    if (!init.signal) return Promise.resolve(input);
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  });
  const response = accountFetch(token + '?grant_type=refresh_token', { method: 'POST' });
  deadline();
  await assert.rejects(response, { name: 'AbortError' });
  assert.deepEqual(clear.mock.calls[0].arguments, [12]);
  assert.equal(await accountFetch(token + '?grant_type=pkce'), token + '?grant_type=pkce');
  assert.equal(clear.mock.callCount(), 1);
});

async function accountFixture(getSession, configured = true) {
  const script = (await readFile(new URL('../cloud-ui.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gm, '');
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      listeners: {}, disabled: false, hidden: false, open: false,
      addEventListener(type, callback) { this.listeners[type] = callback; },
      showModal() { this.open = true; }, close() { this.open = false; },
      setAttribute() {}, removeAttribute() {},
    });
    return nodes.get(id);
  };
  let slow;
  let selected;
  let reloads = 0;
  let notifyAuth;
  runInNewContext(script, {
    accountFetch, initializeAuth, readAuthCallback, readCloudConfig, URL,
    supabase: { createClient: () => ({ auth: { getSession, onAuthStateChange(callback) { notifyAuth = callback; } } }) },
    attachCloud() {}, selectCloudAccount(id) { selected = id; }, selectCloudProfile() {},
    profileName: (user) => user?.user_metadata.full_name ?? '',
    nameInitials: (name) => name ? 'TP' : '',
    location: { href: site, reload() { reloads++; } },
    document: {
      getElementById: node,
      querySelector(selector) {
        if (configured) return { content: selector.includes('-url') ? 'https://cloud.example.test' : 'sb_publishable_fixture' };
      },
    },
    window: { addEventListener() {} },
    setTimeout(callback, delay) {
      if (delay === 10000) slow = callback;
      if (delay === 0) setImmediate(callback);
    },
    clearTimeout() {}, setInterval() {},
  });
  return { node, slow, selected: () => selected, reloads: () => reloads, notifyAuth };
}

test('unconfigured copies stay in guest mode without exposing sign-in fields', async () => {
  const { node, selected } = await accountFixture(() => { throw Error('Unexpected session read'); }, false);
  node('accountOpen').listeners.click();
  assert.equal(node('authForm').hidden, true);
  assert.equal(node('authTabs').hidden, true);
  assert.match(node('authFeedback').textContent, /runs in guest mode/);
  assert.equal(selected(), undefined);
});

test('the account button opens throughout slow session restoration and recovers when the session returns', async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const { node, slow, selected, reloads } = await accountFixture(() => pending);
  assert.equal(node('accountOpen').disabled, false);
  node('accountOpen').listeners.click();
  assert.equal(node('accountDialog').open, true);
  assert.match(node('authFeedback').textContent, /Checking your saved sign-in session/);
  assert.equal(node('authSubmit').disabled, true);
  slow();
  assert.match(node('authFeedback').textContent, /taking longer/);
  assert.equal(node('retryAuth').hidden, false);
  node('retryAuth').listeners.click();
  assert.equal(reloads(), 1);
  finish({ data: { session } });
  await new Promise(setImmediate);
  assert.equal(selected(), session.user.id);
  assert.equal(node('accountAvatar').textContent, 'TP');
  assert.equal(node('accountLabel').textContent, 'Account');
  assert.equal(node('retryAuth').hidden, true);
  assert.equal(node('authSubmit').disabled, false);
});

test('a successful background refresh restores the account after startup failed offline', async () => {
  const { node, selected, notifyAuth } = await accountFixture(async () => ({ error: { message: 'Network unavailable' } }));
  await new Promise(setImmediate);
  assert.equal(node('accountDialog').open, true);
  assert.equal(node('authFeedback').textContent, 'Network unavailable');
  assert.equal(selected(), undefined);
  notifyAuth('TOKEN_REFRESHED', session);
  await new Promise(setImmediate);
  assert.equal(selected(), session.user.id);
  assert.equal(node('accountAvatar').textContent, 'TP');
  assert.equal(node('retryAuth').hidden, true);
});
