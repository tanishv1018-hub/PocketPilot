import { normaliseData } from './backup.js';
import { hasMetro, keepPendingClears, workspaceOf } from './ledger-model.js';

export const accountKey = (id) => `pocketpilot_account_v1:${id}`;

export function readAccount(raw) {
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.pending !== null && typeof value.pending !== 'string')) {
    throw new Error('The saved account copy is invalid.');
  }
  return { ...value, data: normaliseData(value.data) };
}

export function queueAccount(previous, data, operation = crypto.randomUUID()) {
  return { revision: previous?.revision ?? 0, syncedAt: previous?.syncedAt ?? null, pending: operation, data };
}

function checkRemoteVersion(result, minimum) {
  if (!Number.isSafeInteger(result?.revision) || result.revision < minimum ||
      typeof result.updated_at !== 'string' || !Number.isFinite(Date.parse(result.updated_at))) {
    throw new Error('Cloud synchronization returned an invalid or stale version.');
  }
}

export async function syncAccount({ id, local, remote, replace = false }) {
  const before = local.read();
  const state = replace ? null : readAccount(before);
  if (state?.pending && !replace) {
    const queued = JSON.parse(before).data;
    const result = await remote.push(id, { ...state, data: queued });
    if (result?.conflict === true) return 'conflict';
    checkRemoteVersion(result, state.revision + 1);
    if (result.revision !== state.revision + 1) throw new Error('Unexpected cloud acknowledgement.');
    const current = readAccount(local.read());
    if (!current || current.revision !== state.revision) return 'retry';
    const next = { ...current, revision: result.revision, syncedAt: result.updated_at,
      pending: current.pending === state.pending ? null : current.pending };
    if (!next.pending && hasMetro(queued)) {
      local.write(queueAccount(next, { ...next.data, workspace: workspaceOf(next.data) }));
      return 'retry';
    }
    local.write(next);
    return next.pending ? 'retry' : 'synced';
  }
  const result = await remote.pull(id);
  if (local.read() !== before) return 'retry';
  if (result) checkRemoteVersion(result, Math.max(state?.revision ?? 0, 1));
  if (!result && state?.revision > 0) throw new Error('The previously synchronized cloud ledger could not be found.');
  const cloud = result ? normaliseData(result.ledger) : null;
  const migrationNeeded = result && hasMetro(result.ledger);
  if (result && (replace || result.revision !== state?.revision || migrationNeeded)) {
    let previous;
    if (replace) {
      try { previous = readAccount(before); } catch { /* A corrupt local snapshot may be recovered. */ }
    }
    const data = keepPendingClears(previous?.data, cloud);
    const next = {
      data, pending: null,
      revision: result.revision, syncedAt: result.updated_at,
    };
    if (data !== cloud || migrationNeeded) {
      local.write(queueAccount(next, { ...data, workspace: workspaceOf(data) }));
      return 'retry';
    }
    local.write(next);
  }
  if (replace && !result) throw new Error('No cloud copy is available to restore.');
  return 'synced';
}
