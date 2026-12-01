import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountKey, queueAccount, readAccount, syncAccount } from '../cloud-sync.js';

const ledger = (theme = 'dark') => ({ currentCycle: null, history: [], theme });
const id = 'account-a';
const time = '2026-11-26T00:00:00Z';

function fixture(snapshot = null) {
  let raw = snapshot ? JSON.stringify(snapshot) : null;
  const local = { read: () => raw, write: (data) => { raw = JSON.stringify(data); } };
  return { local, state: () => readAccount(raw) };
}

test('guest and separate account copies use distinct keys; an empty cloud account does not upload', async () => {
  assert.notEqual(accountKey(id), accountKey('account-b'));
  assert.notEqual(accountKey(id), 'pocketpilot_irregular_cycles_v1');
  assert.notEqual(accountKey(id), 'pocketpilot_test_cycles_v1');
  const { local, state } = fixture();
  assert.equal(await syncAccount({ id, local, remote: { pull: async () => null } }), 'synced');
  assert.equal(state(), null);
});

test('offline queue survives failures and retries the same operation', async () => {
  const pending = queueAccount(null, ledger(), 'stable-operation');
  const { local, state } = fixture(pending);
  let attempts = 0;
  const remote = { async push(owner, sent) {
    assert.equal(owner, id);
    assert.equal(sent.pending, 'stable-operation');
    if (++attempts === 1) throw new Error('Connection lost');
    return { revision: 1, updated_at: time };
  } };
  await assert.rejects(syncAccount({ id, local, remote }), /Connection lost/);
  assert.deepEqual(state(), pending);
  assert.equal(await syncAccount({ id, local, remote }), 'synced');
  assert.deepEqual(state(), { revision: 1, syncedAt: time, pending: null, data: ledger() });
});

test('a savings preference syncs to another device and retries without changing legacy snapshots', async () => {
  const other = fixture();
  const first = fixture(queueAccount(null, ledger(), 'legacy-operation'));
  const snapshot = { ...ledger(), automaticSavings: { enabled: true, percent: 23.5 } };
  let cloud;
  const remote = {
    async push(owner, state) {
      assert.equal(owner, id);
      assert.deepEqual(state.data, state.pending === 'legacy-operation' ? ledger() : snapshot);
      cloud = { ledger: state.data, revision: state.revision + 1, updated_at: time };
      return cloud;
    },
    async pull() { return cloud; },
  };
  assert.equal(await syncAccount({ id, local: first.local, remote }), 'synced');
  first.local.write(queueAccount(first.state(), snapshot, 'changed-preference'));
  assert.equal(await syncAccount({ id, local: first.local, remote }), 'synced');
  assert.equal(await syncAccount({ id, local: other.local, remote }), 'synced');
  assert.deepEqual(other.state().data, snapshot);
});

test('version conflict preserves a pending ledger until explicitly replacing it', async () => {
  const pending = queueAccount(null, ledger('light'), 'local-operation');
  const { local, state } = fixture(pending);
  const remote = {
    push: async () => ({ conflict: true }),
    pull: async () => ({ revision: 3, updated_at: time, ledger: ledger() }),
  };
  assert.equal(await syncAccount({ id, local, remote }), 'conflict');
  assert.deepEqual(state(), pending);
  assert.equal(await syncAccount({ id, local, remote, replace: true }), 'synced');
  assert.deepEqual(state().data, ledger());
});

test('an edit during an upload is retained and rebased after acknowledgement', async () => {
  const { local, state } = fixture(queueAccount(null, ledger(), 'first'));
  assert.equal(await syncAccount({ id, local, remote: { async push() {
    local.write(queueAccount(state(), ledger('light'), 'second'));
    return { revision: 1, updated_at: time };
  } } }), 'retry');
  assert.equal(state().pending, 'second');
  assert.equal(state().revision, 1);
  assert.deepEqual(state().data, ledger('light'));
});

test('a download does not overwrite edits made while it was in flight', async () => {
  const { local, state } = fixture();
  assert.equal(await syncAccount({ id, local, remote: { async pull() {
    local.write(queueAccount(null, ledger('light'), 'during-pull'));
    return { revision: 1, updated_at: time, ledger: ledger() };
  } } }), 'retry');
  assert.equal(state().pending, 'during-pull');
});

test('migration requires authenticated ownership and atomic revision matching', async () => {
  const sql = await readFile(new URL('../supabase/migrations/001_cloud_ledger.sql', import.meta.url), 'utf8');
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /for select to authenticated using \(\(select auth\.uid\(\)\) = user_id\)/i);
  assert.match(sql, /owner_id is null or owner_id is distinct from expected_owner/i);
  assert.match(sql, /where user_id = owner_id and revision = expected_revision/i);
  assert.match(sql, /on conflict \(user_id\) do nothing/i);
  assert.match(sql, /revoke all .* from public, anon, authenticated/i);
  assert.doesNotMatch(sql, /grant (insert|update|delete)/i);
});

test('malformed acknowledgements preserve pending changes', async () => {
  const pending = queueAccount({ revision: 2 }, ledger('light'), 'pending');
  const { local, state } = fixture(pending);
  for (const acknowledgement of [null, {}, { revision: 2, updated_at: time },
    { revision: 4, updated_at: time }, { revision: 3, updated_at: null }]) {
    await assert.rejects(syncAccount({ id, local, remote: { push: async () => acknowledgement } }), /version|acknowledgement/);
    assert.deepEqual(state().data, pending.data);
    assert.equal(state().pending, 'pending');
  }
});

test('older or missing cloud snapshots cannot rewind a clean saved ledger', async () => {
  const saved = { data: ledger('light'), pending: null, revision: 4, syncedAt: time };
  const { local, state } = fixture(saved);
  for (const snapshot of [null, { ledger: ledger(), revision: 3, updated_at: time }]) {
    await assert.rejects(syncAccount({ id, local, remote: { pull: async () => snapshot } }), /could not be found|stale/);
    assert.deepEqual(state(), saved);
  }
});
