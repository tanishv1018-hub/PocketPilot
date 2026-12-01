import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseData } from '../backup.js';
import { makeCycle, remainingBalance } from '../finance.js';

const date = '2026-11-18';
const transfer = 100;
const expense = { id: 'expense-1', amount: 50, note: '', date, category: 'Food' };
const fund = { id: 'fund-1', amount: 100, note: 'Gift', date };

function backup() {
  return {
    app: 'PocketPilot',
    mode: 'test',
    version: 1,
    currentCycle: {
      ...makeCycle(1000, date, -30), id: 'current',
      expenses: [{ ...expense }], extraFunds: [{ ...fund }],
    },
    history: [{
      id: 'closed', receivedDate: '2026-11-08', closedDate: date, cycleLength: 10,
      allowance: 1000, transfer, totalSpent: 930, closingBalance: -30,
      expenses: [{ ...expense, date: '2026-11-10', amount: 930 }],
    }],
    theme: 'light',
  };
}

test('accepts a valid backup and preserves negative balances', () => {
  const { app, version, mode, ...expected } = backup();
  assert.deepEqual(normaliseData({ app, version, mode, ...expected }), expected);
  assert.equal(remainingBalance(expected.currentCycle), 920);
});

test('savings preferences round-trip without changing recorded transfers or migrating legacy snapshots', () => {
  const ledger = backup();
  assert.equal(Object.hasOwn(normaliseData(ledger), 'automaticSavings'), false);
  for (const preference of [{ enabled: false, percent: 10 }, { enabled: true, percent: 0 }, { enabled: true, percent: 100 }]) {
    const saved = normaliseData({ ...ledger, automaticSavings: preference });
    assert.deepEqual(normaliseData(JSON.parse(JSON.stringify(saved))), saved);
    assert.deepEqual(saved.automaticSavings, preference);
    assert.deepEqual(saved.currentCycle, ledger.currentCycle);
    assert.deepEqual(saved.history, ledger.history);
  }
  for (const automaticSavings of [null, [], {}, { enabled: 'false', percent: 10 }, ...[-1, 101, Infinity, 1.001, '10'].map(
    (percent) => ({ enabled: true, percent }))]) {
    assert.throws(() => normaliseData({ ...ledger, automaticSavings }), /Automatic Savings/);
  }
});

test('loads legacy records with no Extra Funds field', () => {
  const legacy = backup();
  delete legacy.currentCycle.extraFunds;
  delete legacy.history[0].expenses;
  const restored = normaliseData(legacy);
  assert.deepEqual(restored.currentCycle.extraFunds, []);
  assert.deepEqual(restored.history[0].expenses, []);
  assert.equal(remainingBalance(restored.currentCycle), 820);
  assert.equal(Object.hasOwn(restored.history[0], 'extraFunds'), false);
  assert.equal(Object.hasOwn(restored.history[0], 'savingsGoal'), false);
  assert.equal(Object.hasOwn(legacy.currentCycle, 'extraFunds'), false);
});

test('closed Extra Funds and savings goals survive backup and cloud snapshot normalization', () => {
  const saved = backup();
  const closed = saved.history[0];
  closed.extraFunds = [{ ...fund, date: '2026-11-10' }];
  closed.savingsGoal = 250;
  assert.deepEqual(normaliseData(JSON.parse(JSON.stringify(saved))).history[0], closed);
  closed.savingsGoal = -1;
  assert.throws(() => normaliseData(saved), /invalid savings goal/);
});

test('preserves multiple valid Extra Funds entries through a JSON round trip', () => {
  const original = backup();
  original.currentCycle.extraFunds.push({ ...fund, id: 'fund-2', amount: '25.75', note: '' });
  const restored = normaliseData(JSON.parse(JSON.stringify(original)));
  assert.deepEqual(restored.currentCycle.extraFunds.map(({ amount }) => amount), [100, 25.75]);
  assert.equal(remainingBalance(restored.currentCycle), 945.75);
  assert.deepEqual(normaliseData(JSON.parse(JSON.stringify(restored))), restored);
});

test('rejects malformed Extra Funds collections', () => {
  for (const collection of [null, {}, 1, 'none', [null], [[]]]) {
    const input = backup();
    input.currentCycle.extraFunds = collection;
    assert.throws(() => normaliseData(input), /current cycle Extra Funds/);
  }
  const input = backup();
  input.history[0].extraFunds = {};
  assert.throws(() => normaliseData(input), /History cycle 1 Extra Funds/);
});

test('rejects invalid Extra Funds amounts', () => {
  for (const amount of [0, -1, 0.001, Infinity, NaN, 1e308, 'NaN', '', '0x10', true, null, [1]]) {
    const input = backup();
    input.currentCycle.extraFunds[0].amount = amount;
    assert.throws(() => normaliseData(input), /Extra Funds entry 1.*amount/);
  }
});

test('rejects invalid Extra Funds IDs, notes and dates', () => {
  for (const fields of [{ id: '' }, { id: 1 }, { note: null }, { note: 'a'.repeat(71) }, { date: '2026-02-30' }]) {
    const input = backup();
    Object.assign(input.currentCycle.extraFunds[0], fields);
    assert.throws(() => normaliseData(input), /Extra Funds entry 1/);
  }
  const input = backup();
  input.currentCycle.extraFunds.push({ ...fund });
  assert.throws(() => normaliseData(input), /Extra Funds entry 2.*repeated ID/);
});

test('requires numeric non-negative safe integers for historical cycle lengths', () => {
  for (const cycleLength of [-1, 2.5, '10', Infinity, 2 ** 53, null, '<b>10</b>']) {
    const input = backup();
    input.history[0].cycleLength = cycleLength;
    assert.throws(() => normaliseData(input), /History cycle 1.*cycle length/);
  }
  const input = backup();
  input.history[0].cycleLength = 0;
  assert.equal(normaliseData(input).history[0].cycleLength, 10);
  input.history[0].closedDate = input.history[0].receivedDate;
  assert.equal(normaliseData(input).history[0].cycleLength, 0);
});

test('rejects malformed historical expense lists and records', () => {
  for (const expenses of [null, {}, [null], [{ ...expense, category: [] }],
    [{ ...expense, amount: -20 }], [{ ...expense, date: '2026-02-30' }],
    [{ ...expense, id: 42 }], [{ ...expense, note: {} }], [expense, expense]]) {
    const input = backup();
    input.history[0].expenses = expenses;
    assert.throws(() => normaliseData(input), /History cycle 1 expenses/);
  }
});

test('rejects invalid current and historical cycle amounts', () => {
  for (const [key, value] of [['allowance', 0], ['transfer', 2000], ['spendableBase', -1], ['carryover', true], ['savingsGoal', -1]]) {
    const input = backup();
    input.currentCycle[key] = value;
    assert.throws(() => normaliseData(input), /current cycle/);
  }
  for (const [key, value] of [['allowance', -1], ['totalSpent', -1], ['closingBalance', 'bad']]) {
    const input = backup();
    input.history[0][key] = value;
    assert.throws(() => normaliseData(input), /History cycle 1/);
  }
});

test('rejects individually valid amounts that would exceed the supported cycle total', () => {
  const input = backup();
  input.currentCycle.extraFunds = [
    { ...fund, amount: 50_000_000_000_000 },
    { ...fund, id: 'fund-2', amount: 50_000_000_000_000 },
  ];
  assert.throws(() => normaliseData(input), /current cycle totals exceed/);
});

test('restores supported appearance values and substitutes defaults for invalid preferences', () => {
  const input = backup();
  input.appearance = { accent: 'blue', fontSize: 'large', density: 'compact' };
  assert.deepEqual(normaliseData(JSON.parse(JSON.stringify(input))).appearance, input.appearance);
  input.appearance = { accent: '<b>invalid</b>', fontSize: {}, density: 'compact' };
  assert.deepEqual(normaliseData(input).appearance, { accent: 'violet', fontSize: 'standard', density: 'compact' });
});

test('rejects repeated history IDs and collisions with the active cycle', () => {
  const input = backup();
  input.history.push({ ...input.history[0], totalSpent: 900 });
  assert.throws(() => normaliseData(input), /History cycle 2 repeats a cycle ID/);
  input.history.pop();
  input.currentCycle.id = input.history[0].id;
  assert.throws(() => normaliseData(input), /History cycle 1 repeats a cycle ID/);
});

test('Test Mode restore rejects unsafe history without changing data and escapes valid text', async (t) => {
  const nodes = new Map();
  const getElementById = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      listeners: {},
      addEventListener(type, handler) { this.listeners[type] = handler; },
      classList: { add() {}, remove() {}, toggle() {} },
    });
    return nodes.get(id);
  };
  const testKey = 'pocketpilot_test_cycles_v1';
  const original = JSON.stringify(backup());
  const saved = new Map([[testKey, original]]);
  const writes = [];
  let confirmations = 0;
  const globals = {
    document: {
      addEventListener() {},
      getElementById, querySelector: () => ({}), querySelectorAll: () => [],
      documentElement: { dataset: {} }, body: getElementById('body'),
    },
    localStorage: {
      getItem: (key) => saved.get(key),
      setItem(key, value) { writes.push(key); saved.set(key, value); },
    },
    window: { addEventListener() {}, confirm() { confirmations++; return true; } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  t.mock.method(globalThis, 'setTimeout', () => undefined);
  await import('../app.js');
  getElementById('modeToggle').listeners.click();
  const dashboard = getElementById('appContent');
  const before = dashboard.innerHTML;
  const restore = async (text) => {
    const target = { files: [{ text: async () => text }], value: 'backup.json' };
    await getElementById('importFile').listeners.change({ target });
    assert.equal(target.value, '');
  };

  const input = backup();
  input.history[0].cycleLength = '<b>unexpected markup</b>';
  await restore(JSON.stringify(input));
  assert.match(getElementById('toast').textContent, /invalid closing date or cycle length/);
  await restore('{');
  assert.match(getElementById('toast').textContent, /not valid JSON/);
  const invalidFunds = backup();
  invalidFunds.currentCycle.extraFunds = null;
  await restore(JSON.stringify(invalidFunds));
  assert.match(getElementById('toast').textContent, /Extra Funds must be a list/);
  const duplicateHistory = backup();
  duplicateHistory.history.push(duplicateHistory.history[0]);
  await restore(JSON.stringify(duplicateHistory));
  assert.match(getElementById('toast').textContent, /repeats a cycle ID/);
  assert.deepEqual(writes, []);
  assert.equal(confirmations, 0);
  assert.equal(saved.get(testKey), original);
  assert.equal(dashboard.innerHTML, before);

  input.history[0].cycleLength = 10;
  input.history[0].expenses[0].category = '<b>category</b>';
  input.currentCycle.expenses[0].category = '__proto__';
  input.currentCycle.expenses[0].note = '<b>expense note</b>';
  input.currentCycle.extraFunds[0].id = 'id" with quote';
  input.currentCycle.extraFunds[0].note = '<b>fund note</b>';
  await restore(JSON.stringify(input));
  assert.deepEqual(writes, [testKey]);
  assert.equal(confirmations, 1);
  assert.deepEqual(JSON.parse(saved.get(testKey)), normaliseData(input));
  assert.match(dashboard.innerHTML, /&lt;b&gt;expense note&lt;\/b&gt;/);
  assert.match(dashboard.innerHTML, /&lt;b&gt;fund note&lt;\/b&gt;/);
  assert.match(dashboard.innerHTML, /data-delete-fund="id&quot; with quote"/);
  assert.match(dashboard.innerHTML, /<span>__proto__<\/span>/);
  assert.match(dashboard.innerHTML, /<span>&lt;b&gt;category&lt;\/b&gt;<\/span>/);
  assert.doesNotMatch(dashboard.innerHTML, /<b>((expense|fund) note|category)<\/b>/);
});
