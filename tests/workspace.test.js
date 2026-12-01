import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseData } from '../backup.js';
import { queueAccount, readAccount, syncAccount } from '../cloud-sync.js';
import { makeCycle, remainingBalance } from '../finance.js';
import { excelReportData } from '../excel-report.js';
import { spendingAnalytics } from '../analytics.js';
import { bookTransactions, clearBook, expenseCategories, restoreLedger, startBook, workspaceOf } from '../ledger-model.js';
import { attributionInputs, categoryOptions, readAttribution } from '../workspace-ui.js';

const day = '2026-11-01';
const today = '2026-11-03';
const stamp = today + 'T00:00:00Z';
const family = { id: 'family-a', name: 'Original name' };
const cash = { id: 'cash', name: 'Cash' };
const expense = { id: 'expense-a', date: day, amount: 30, note: '', category: 'Metro', member: family, paymentMethod: cash };
const extra = { id: 'extra-a', date: day, amount: 40, note: 'Gift', paymentMethod: cash };
const legacy = () => ({ currentCycle: { ...makeCycle(1000, day, -20), id: 'active-cycle', savingsGoal: 400,
  expenses: [{ ...expense }], extraFunds: [{ ...extra }], member: family }, history: [], theme: 'light' });
const configured = () => {
  const ledger = legacy();
  return { ...ledger, workspace: { ...workspaceOf(ledger), mode: 'family',
    members: [{ ...family, name: 'Renamed', archived: true }],
    paymentMethods: [{ ...cash, name: 'Wallet', archived: false }],
  } };
};

test('a new book archives all existing financial records without carrying balances or losing settings', () => {
  const original = configured();
  const next = startBook(original, today, 'next');
  assert.equal(next.currentCycle, null);
  assert.deepEqual(next.history, []);
  assert.deepEqual(next.workspace.archives[0].currentCycle, original.currentCycle);
  assert.equal(remainingBalance(next.workspace.archives[0].currentCycle), remainingBalance(original.currentCycle));
  assert.equal(next.workspace.mode, 'family');
  assert.deepEqual(next.workspace.members, original.workspace.members);
  assert.deepEqual(next.workspace.paymentMethods, original.workspace.paymentMethods);
  assert.equal(next.theme, 'light');
  assert.equal(workspaceOf(startBook(legacy(), today, 'next')).mode, 'individual');
  assert.deepEqual(normaliseData(JSON.parse(JSON.stringify(next))).workspace.archives[0].currentCycle.expenses[0].member, family);
});

test('clearing a selected book removes its data and permanently reserves its ID', () => {
  const archive = startBook(configured(), today, 'new-active');
  const original = { ...archive, currentCycle: { ...makeCycle(100, today), id: 'new' } };
  const archivedClear = clearBook(original, 'legacy', 'unused');
  assert.deepEqual(archivedClear.workspace.archives, []);
  assert.deepEqual(archivedClear.workspace.deletedBookIds, ['legacy']);
  assert.deepEqual(archivedClear.currentCycle, original.currentCycle);
  const activeClear = clearBook(archivedClear, 'new-active', 'blank');
  assert.equal(activeClear.currentCycle, null);
  assert.deepEqual(activeClear.workspace.deletedBookIds, ['legacy', 'new-active']);
  assert.equal(activeClear.workspace.bookId, 'blank');
  assert.deepEqual(activeClear.workspace.members, original.workspace.members);
  assert.throws(() => restoreLedger(activeClear, configured(), today), /permanently cleared/);
  assert.throws(() => normaliseData({ ...original, workspace: { ...original.workspace, deletedBookIds: ['legacy'] } }), /repeated/);
});

test('legacy backup restore keeps archives and existing workspace preferences', () => {
  const existing = clearBook(startBook(startBook(configured(), today, 'older'), today, 'new'), 'legacy');
  const backup = normaliseData(legacy());
  const restored = restoreLedger(existing, backup, today);
  assert.deepEqual(restored.workspace, existing.workspace);
  assert.equal(restored.currentCycle.expenses[0].category, 'Transport');
  assert.equal(restored.workspace.archives.length, 1);
});

test('restoring an archived book export keeps the archive and the previously active book', () => {
  const original = normaliseData(configured());
  const workspace = startBook(original, today, 'active');
  const restored = restoreLedger(workspace, original, today);
  assert.notEqual(restored.workspace.bookId, 'legacy');
  assert.deepEqual(restored.currentCycle, original.currentCycle);
  assert.deepEqual(restored.workspace.archives.map(({ id }) => id), ['legacy', 'active']);
  assert.deepEqual(restored.workspace.archives[0].currentCycle, original.currentCycle);
});

test('Metro migration applies to active, closed, and archived books without changing balances', () => {
  const old = legacy();
  old.history.push({ ...old.currentCycle, id: 'closed-cycle', closedDate: today,
    totalSpent: 30, closingBalance: 890, cycleLength: 2 });
  const saved = startBook(old, today, 'next');
  saved.currentCycle = old.currentCycle;
  const normal = normaliseData(saved);
  assert.equal(normal.currentCycle.expenses[0].category, 'Transport');
  assert.equal(normal.workspace.archives[0].history[0].expenses[0].category, 'Transport');
  assert.equal(normal.workspace.archives[0].history[0].closingBalance, 890);
  assert.equal(remainingBalance(normal.currentCycle), remainingBalance(old.currentCycle));
  assert.deepEqual(normaliseData(normal), normal);
});

test('form, filter, and analysis categories use the approved order with Other last', () => {
  assert.deepEqual(expenseCategories, ['Transport', 'Food', 'Entertainment', 'Shopping', 'Education',
    'Groceries', 'Healthcare', 'Rent & Housing', 'Bills & Utilities', 'Subscriptions', 'Travel',
    'Fitness & Sports', 'Personal Care', 'Gifts & Donations', 'Repairs & Maintenance', 'Other']);
  for (const selected of [undefined, 'Groceries']) {
    assert.deepEqual([...categoryOptions(selected).matchAll(/<option[^>]+>([^<]+)<\/option>/g)]
      .map(([, value]) => value.replaceAll('&amp;', '&')), expenseCategories);
  }
  const cycle = { ...legacy().currentCycle, expenses: [{ ...expense, category: 'Other', amount: 500 }, expense] };
  assert.deepEqual(spendingAnalytics(cycle, [], today).categoryEntries.map(([category]) => category), ['Transport', 'Other']);
});

test('live labels are optional and renaming or archiving never rewrites transaction attribution', (t) => {
  const ledger = normaliseData(configured());
  const workspace = workspaceOf(ledger);
  const ids = { 'edit-paymentMethod': { value: cash.id }, 'new-paymentMethod': { value: '' } };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: (id) => ids[id] } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : delete globalThis.document);
  assert.match(attributionInputs('new', workspace), /Not Specified/);
  assert.doesNotMatch(attributionInputs('new', workspace), /Renamed/);
  assert.match(attributionInputs('new', workspace), /Wallet/);
  const individual = { ...workspace, mode: 'individual' };
  assert.doesNotMatch(attributionInputs('new', individual), /Family member/);
  assert.deepEqual(readAttribution('new', individual), {});
  assert.deepEqual(readAttribution('edit', individual, expense), { member: family, paymentMethod: cash });
  assert.deepEqual(bookTransactions(ledger, { member: family.id }).map(({ kind }) => kind), ['Allowance', 'Expense']);
  assert.deepEqual(bookTransactions(ledger, { member: 'unassigned' }).map(({ kind }) => kind), ['Extra Funds']);
  assert.deepEqual(bookTransactions(ledger, { paymentMethod: cash.id, category: 'Transport' }).map(({ kind }) => kind), ['Expense']);
  const report = excelReportData(ledger, { scope: 'all', today, filters: { paymentMethod: cash.id } });
  assert.deepEqual(report.expenses[0].slice(5), [family.name, cash.name]);
  assert.deepEqual(report.funds[0].slice(4), ['Not Specified', cash.name]);
  assert.equal(report.allowance, 0);
  assert.equal(report.activeBalance, null);
  assert.equal(report.weekly[0][4], 30);
});

function localStore(value) {
  let raw = JSON.stringify(value);
  return { read: () => raw, write: (next) => { raw = JSON.stringify(next); } };
}

test('replacing a stale cloud copy preserves a pending clear and its data remains absent', async () => {
  const saved = startBook(configured(), today, 'fresh');
  const pending = clearBook(saved, 'legacy');
  const local = localStore(queueAccount({ revision: 4 }, pending, 'offline-clear'));
  const remote = { push: async () => ({ conflict: true }),
    pull: async () => ({ revision: 5, ledger: saved, updated_at: stamp }) };
  assert.equal(await syncAccount({ id: 'user', local, remote }), 'conflict');
  assert.equal(await syncAccount({ id: 'user', local, remote, replace: true }), 'retry');
  const rebased = readAccount(local.read());
  assert.equal(rebased.revision, 5);
  assert.deepEqual(rebased.data.workspace.deletedBookIds, ['legacy']);
  assert.deepEqual(rebased.data.workspace.archives, []);
  remote.push = async (_, state) => {
    assert.deepEqual(state.data.workspace.archives, []);
    return { revision: 6, updated_at: stamp };
  };
  assert.equal(await syncAccount({ id: 'user', local, remote }), 'synced');
});

test('cloud migration queues Transport at the same revision and retries legacy operations byte-safely', async () => {
  const unconverted = legacy();
  const local = localStore({ revision: 2, data: unconverted, pending: null });
  const remote = { pull: async () => ({ revision: 2, ledger: unconverted, updated_at: stamp }) };
  assert.equal(await syncAccount({ id: 'user', local, remote }), 'retry');
  assert.equal(JSON.parse(local.read()).data.currentCycle.expenses[0].category, 'Transport');
  assert.equal(JSON.parse(local.read()).data.workspace.bookId, 'legacy');
  const pending = localStore(queueAccount({ revision: 2 }, unconverted, 'original-operation'));
  remote.push = async (_, state) => {
    assert.deepEqual(state.data, unconverted);
    assert.equal(state.pending, 'original-operation');
    return { revision: 3, updated_at: stamp };
  };
  assert.equal(await syncAccount({ id: 'user', local: pending, remote }), 'retry');
  assert.equal(JSON.parse(pending.read()).data.currentCycle.expenses[0].category, 'Transport');
});
