import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { makeCycle, remainingBalance } from '../finance.js';

const realKey = 'pocketpilot_irregular_cycles_v1';
const testKey = 'pocketpilot_test_cycles_v1';

async function appFixture(t, initial = []) {
  const saved = new Map(initial);
  const writes = [];
  const nodes = new Map();
  const controls = { writeError: false, readError: false, confirm: true };
  function element(attributes = {}) {
    return {
      ...attributes, listeners: {}, value: '',
      get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); },
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(type, listener) { this.listeners[type] = listener; },
      dispatchEvent(event) { this.listeners[event.type]?.(event); },
      click() {}, remove() {},
      showModal() { this.open = true; },
      close() { this.open = false; },
    };
  }
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const expenseDelete = element({ dataset: { delete: 'expense-1' } });
  const fundDelete = element({ dataset: { deleteFund: 'fund-1' } });
  const blobs = [];
  const downloads = [];
  const timers = [];
  const windowEvents = new Map();
  const documentEvents = new Map();
  const globals = {
    document: {
      visibilityState: 'visible',
      addEventListener: (type, listener) => documentEvents.set(type, listener),
      getElementById: get, querySelector: () => ({}),
      querySelectorAll(selector) {
        if (selector === '[data-delete]') return [expenseDelete];
        if (selector === '[data-delete-fund]') return [fundDelete];
        return [];
      },
      documentElement: { dataset: {} }, body: { ...get('body'), appendChild() {} },
      createElement: () => ({
        ...element(),
        click() { downloads.push({ filename: this.download, blob: blobs[Number(this.href)] }); },
      }),
    },
    localStorage: {
      getItem(key) {
        if (key === testKey && controls.readError) throw new Error('Storage blocked');
        return saved.get(key) ?? null;
      },
      setItem(key, value) {
        if (controls.writeError) throw new Error('Quota exceeded');
        writes.push(key);
        saved.set(key, value);
      },
    },
    window: { addEventListener: (type, listener) => windowEvents.set(type, listener),
      confirm: () => controls.confirm, scrollTo() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => { timers.push({ callback, delay }); });
  t.mock.method(URL, 'createObjectURL', (blob) => String(blobs.push(blob) - 1));
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const { captureExcelContext, selectCloudAccount, selectCloudProfile } = await import(`../app.js?${t.name}`);
  return {
    captureExcelContext, selectCloudAccount, selectCloudProfile, timers, windowEvents, documentEvents,
    get, controls, saved, writes, expenseDelete, fundDelete, downloads,
    click: (id) => get(id).listeners.click(),
    setDate(date) { get('simulatedDate').listeners.change({ target: { value: date } }); },
    submit: (id) => get(id).listeners.submit({ preventDefault() {} }),
    toast: () => get('toast').textContent,
    dashboard: () => get('appContent').innerHTML,
    data: () => JSON.parse(saved.get(testKey)),
    restore(input) {
      return get('importFile').listeners.change({
        target: { files: [{ text: async () => JSON.stringify(input) }], value: 'test.json' },
      });
    },
  };
}

test('dashboard updates on a local boundary, on page restoration, and when returning to the foreground', async (t) => {
  const local = (hour, minute, second = 0) => +new Date(2026, 10, 26, hour, minute, second);
  t.mock.timers.enable({ apis: ['Date'], now: local(11, 59, 59) });
  const account = JSON.stringify({ revision: 1, pending: null, data: openCycle() });
  const app = await appFixture(t, [['pocketpilot_account_v1:greeting', account]]);
  app.selectCloudAccount('greeting');
  app.selectCloudProfile('greeting', 'Ada Lovelace');
  const heading = app.get('dashboardGreeting');
  assert.equal(heading.textContent, 'Good morning, Ada');
  assert.equal(app.timers.at(-1).delay, 1000);
  t.mock.timers.setTime(local(12, 0));
  app.timers.at(-1).callback();
  assert.equal(heading.textContent, 'Good afternoon, Ada');
  t.mock.timers.setTime(local(17, 0));
  document.visibilityState = 'hidden';
  app.documentEvents.get('visibilitychange')();
  assert.equal(heading.textContent, 'Good afternoon, Ada');
  document.visibilityState = 'visible';
  app.documentEvents.get('visibilitychange')();
  assert.equal(heading.textContent, 'Good evening, Ada');
  t.mock.timers.setTime(+new Date(2026, 10, 27, 5, 0));
  app.windowEvents.get('pageshow')();
  assert.equal(heading.textContent, 'Good morning, Ada');
  app.selectCloudAccount(null);
  assert.equal(heading.textContent, 'Welcome to PocketPilot');
});

test('Excel selects only the active ledger and invalidates a download when the workspace changes', async (t) => {
  const source = (amount) => ({ currentCycle: makeCycle(amount, '2026-11-16'), history: [], theme: 'dark' });
  const account = (amount) => JSON.stringify({ revision: 1, pending: null, data: source(amount) });
  const fixture = await appFixture(t, [
    [realKey, JSON.stringify(source(1000))], [testKey, JSON.stringify(source(2000))],
    ['pocketpilot_account_v1:a', account(3000)], ['pocketpilot_account_v1:b', account(4000)],
  ]);
  const guest = fixture.captureExcelContext();
  fixture.selectCloudAccount('a');
  const a = fixture.captureExcelContext();
  fixture.selectCloudAccount('b');
  assert.equal(fixture.captureExcelContext().ledger.currentCycle.allowance, 4000);
  fixture.click('modeToggle');
  const testing = fixture.captureExcelContext();
  assert.equal(testing.mode, 'test');
  assert.equal(testing.ledger.currentCycle.allowance, 2000);
  fixture.click('modeToggle');
  assert.equal(testing.isCurrent(), false);
  assert.equal(guest.ledger.currentCycle.allowance, 1000);
  assert.equal(a.ledger.currentCycle.allowance, 3000);
  assert.equal(a.isCurrent(), false);
  assert.equal(guest.isCurrent(), false);
});

test('dashboard storage wording follows the active workspace', async (t) => {
  const app = await appFixture(t);
  const status = app.get('storageStatus');
  const mode = app.get('storageMode');
  assert.equal(mode.textContent, 'Guest workspace');
  assert.match(status.textContent, /Guest records are stored in this browser/);

  app.selectCloudAccount('account');
  assert.equal(mode.textContent, 'Account workspace');
  assert.match(status.textContent, /stored in this browser and sync to Supabase when online/);

  app.click('modeToggle');
  assert.equal(mode.textContent, 'Test workspace');
  assert.match(status.textContent, /^TEST MODE.*stay local/);

  app.selectCloudAccount(null);
  assert.equal(mode.textContent, 'Test workspace');
  app.click('modeToggle');
  assert.equal(mode.textContent, 'Guest workspace');
  assert.match(status.textContent, /Guest records are stored in this browser/);
});

test('book controls confirm changes, export the selected archive, and keep other modes isolated', async (t) => {
  const real = JSON.stringify(openCycle());
  const testing = JSON.stringify(openCycle());
  const app = await appFixture(t, [[realKey, real], [testKey, testing]]);
  app.click('modeToggle');
  app.click('booksOpen');
  app.controls.confirm = false;
  app.click('clearBook');
  assert.equal(app.saved.get(testKey), testing);
  app.click('startBook');
  assert.equal(app.saved.get(testKey), testing);
  app.controls.confirm = true;
  app.click('startBook');
  assert.equal(app.data().currentCycle, null);
  assert.equal(app.data().workspace.archives.length, 1);
  app.click('booksOpen');
  app.get('bookSelection').listeners.change({ target: { value: 'legacy' } });
  app.click('viewBook');
  assert.match(app.get('recordsTitle').textContent, /Book archived/);
  assert.match(app.get('recordRows').innerHTML, /Allowance/);
  assert.equal(app.captureExcelContext({ bookId: 'legacy' }).ledger.currentCycle.id,
    JSON.parse(testing).currentCycle.id);
  app.click('recordBackup');
  const backup = JSON.parse(await app.downloads.at(-1).blob.text());
  assert.equal(backup.version, 2);
  assert.equal(backup.workspace.bookId, 'legacy');
  assert.equal(backup.currentCycle.allowance, 2000);
  app.click('recordsClose');
  app.click('booksOpen');
  app.get('bookSelection').listeners.change({ target: { value: 'legacy' } });
  app.click('clearBook');
  assert.deepEqual(app.data().workspace.deletedBookIds, ['legacy']);
  assert.throws(() => app.captureExcelContext({ bookId: 'legacy' }), /no longer available/);
  assert.equal(app.saved.get(realKey), real);
});

test('Tools exposes workspace settings and Individual Mode can filter historical members', async (t) => {
  const index = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const tools = index.match(/<details[^>]+id="workspaceTools">([\s\S]+?)<\/details>/)[1];
  assert.deepEqual([...tools.matchAll(/<button[^>]+id="([^"]+)"/g)].slice(0, 3).map(([, id]) => id),
    ['labelsOpen', 'recordsOpen', 'booksOpen']);
  assert.match(tools, /Individual \/ Family Mode &amp; payment methods/);
  assert.match(tools, /Filter by member or payment/);

  const member = { id: 'family-a', name: 'Alex' };
  const data = openCycle();
  data.currentCycle.expenses = [
    { id: 'one', date: '2026-11-16', amount: 5, note: 'Attributed', category: 'Food', member },
    { id: 'two', date: '2026-11-16', amount: 6, note: 'Unassigned', category: 'Food' },
  ];
  const app = await appFixture(t, [[realKey, JSON.stringify(data)]]);
  assert.doesNotMatch(app.dashboard(), /id="expense-member"/);
  app.click('labelsOpen');
  assert.equal(app.get('workspaceMode').value, 'individual');
  assert.equal(app.get('membersSection').hidden, true);
  app.click('labelsClose');
  app.click('recordsOpen');
  assert.match(app.get('filter-member').innerHTML, /Alex/);
  assert.notEqual(app.get('recordMemberFilter').hidden, true);
  app.get('filter-member').value = member.id;
  app.get('recordFilters').listeners.change();
  assert.match(app.get('recordRows').innerHTML, /Attributed/);
  assert.doesNotMatch(app.get('recordRows').innerHTML, /Unassigned/);
});

test('allowance and Extra Funds attribution is optional and rollover archives the original names', async (t) => {
  const family = { id: 'person', name: 'Alex', archived: false };
  const cash = { id: 'cash', name: 'Cash', archived: false };
  const snapshot = { currentCycle: null, history: [], theme: 'dark', workspace: {
    bookId: 'active', archives: [], deletedBookIds: [], mode: 'family', members: [family], paymentMethods: [cash],
  } };
  const app = await appFixture(t, [[testKey, JSON.stringify(snapshot)]]);
  app.click('modeToggle');
  app.setDate('2026-11-16');
  app.get('allowanceInput').value = '1000';
  app.get('receivedDate').value = '2026-11-16';
  app.get('intake-member').value = family.id;
  app.get('intake-paymentMethod').value = cash.id;
  app.click('startCycleButton');
  app.get('extraFundsAmount').value = '30';
  app.get('extra-member').value = family.id;
  app.submit('extraFundsForm');
  app.setDate('2026-11-17');
  app.get('nextAllowance').value = '1000';
  app.get('nextDate').value = '2026-11-17';
  app.submit('rolloverForm');
  const { currentCycle, history } = app.data();
  assert.deepEqual(history[0].member, { id: 'person', name: 'Alex' });
  assert.deepEqual(history[0].paymentMethod, { id: 'cash', name: 'Cash' });
  assert.deepEqual(history[0].extraFunds[0].member, history[0].member);
  assert.equal(history[0].extraFunds[0].paymentMethod, undefined);
  assert.equal(currentCycle.member, undefined);
  assert.equal(currentCycle.paymentMethod, undefined);
});

function openCycle() {
  return { currentCycle: makeCycle(2000, '2026-11-16'), history: [], theme: 'dark' };
}

test('failed writes preserve state and form values and allow a clean retry', async (t) => {
  const app = await appFixture(t);
  app.click('modeToggle');
  app.setDate('2026-11-16');
  app.get('receivedDate').value = '2026-11-16';
  for (const amount of ['0', '-1', '0.001', 'Infinity', '1e308', '']) {
    app.get('allowanceInput').value = amount;
    app.click('startCycleButton');
    assert.match(app.toast(), /positive allowance within range/);
  }
  assert.deepEqual(app.writes, []);
  app.get('allowanceInput').value = '2000';
  app.controls.writeError = true;
  app.click('startCycleButton');
  assert.match(app.toast(), /Changes were not saved/);
  assert.match(app.get('storageStatus').textContent, /^TEST MODE.*not saved/);
  assert.match(app.dashboard(), /id="intakeForm"/);
  assert.equal(app.get('allowanceInput').value, '2000');
  app.controls.writeError = false;
  app.click('startCycleButton');
  assert.match(app.toast(), /allowance cycle has started/);
  assert.match(app.dashboard(), /DAY 0/);
  assert.doesNotMatch(app.get('storageStatus').textContent, /not saved/);
  assert.deepEqual(app.writes, [testKey]);
});

test('storage locks and read errors stay in their mode and recovery needs a successful write', async (t) => {
  const valid = openCycle();
  const raw = JSON.stringify(valid);
  const app = await appFixture(t, [[realKey, raw], [testKey, '{broken']]);
  app.click('modeToggle');
  assert.match(app.get('storageStatus').textContent, /could not read the saved records/);
  app.click('themeToggle');
  assert.equal(app.saved.get(testKey), '{broken');
  app.click('modeToggle');
  assert.doesNotMatch(app.get('storageStatus').textContent, /could not read|not saved/);
  app.controls.readError = true;
  app.click('modeToggle');
  assert.match(app.toast(), /could not read browser storage/);
  app.controls.readError = false;
  await app.restore({ ...valid, mode: 'test' });
  assert.match(app.toast(), /Reload when browser storage is available/);
  app.click('modeToggle');
  app.click('modeToggle');
  app.controls.writeError = true;
  await app.restore({ ...valid, mode: 'test' });
  assert.match(app.toast(), /not saved/);
  assert.match(app.dashboard(), /id="intakeForm"/);
  app.controls.writeError = false;
  await app.restore({ ...valid, mode: 'test', version: 99 });
  assert.match(app.toast(), /version is not supported/);
  await app.restore({ ...valid, mode: 'real' });
  assert.match(app.toast(), /belongs to Real Mode/);
  await app.restore({ ...valid, mode: 'test' });
  assert.match(app.toast(), /Backup restored successfully/);
  assert.deepEqual(app.data(), valid);
  assert.equal(app.saved.get(realKey), raw);
  assert.deepEqual(app.writes, [testKey]);
});

test('an in-flight backup cannot restore after changing modes', async (t) => {
  const app = await appFixture(t);
  app.click('modeToggle');
  let finishRead;
  const read = new Promise((resolve) => { finishRead = resolve; });
  const importing = app.get('importFile').listeners.change({
    target: { files: [{ text: () => read }], value: 'test.json' },
  });
  app.click('modeToggle');
  app.click('modeToggle');
  finishRead(JSON.stringify({ ...openCycle(), mode: 'test' }));
  await importing;
  assert.match(app.toast(), /Mode changed/);
  assert.deepEqual(app.writes, []);
});

test('expense and Extra Funds deletion respect cancellation and failed writes', async (t) => {
  const fixture = openCycle();
  fixture.currentCycle.expenses = [{ id: 'expense-1', amount: 630, note: '', category: 'Food', date: '2026-11-21' }];
  fixture.currentCycle.extraFunds = [{ id: 'fund-1', amount: 300, note: '', date: '2026-11-22' }];
  const app = await appFixture(t, [[testKey, JSON.stringify(fixture)]]);
  app.click('modeToggle');
  assert.match(app.dashboard(), /<strong>30%<\/strong>/);
  app.controls.confirm = false;
  app.expenseDelete.listeners.click();
  app.fundDelete.listeners.click();
  assert.deepEqual(app.writes, []);
  app.controls.confirm = true;
  app.controls.writeError = true;
  app.expenseDelete.listeners.click();
  assert.match(app.toast(), /not saved/);
  assert.equal(remainingBalance(app.data().currentCycle), 1470);
  app.controls.writeError = false;
  app.fundDelete.listeners.click();
  assert.equal(remainingBalance(app.data().currentCycle), 1170);
  assert.match(app.dashboard(), /<strong>35%<\/strong>/);
  app.expenseDelete.listeners.click();
  assert.equal(remainingBalance(app.data().currentCycle), 1800);
  assert.equal(app.data().currentCycle.expenses.length, 0);
});

test('invalid dates and oversized cycle totals cannot create transactions', async (t) => {
  const fixture = openCycle();
  fixture.currentCycle.extraFunds = [{ id: 'fund-1', amount: 50_000_000_000_000, note: '', date: '2026-11-16' }];
  const app = await appFixture(t, [[testKey, JSON.stringify(fixture)]]);
  app.click('modeToggle');
  app.setDate('2026-11-15');
  app.get('expenseAmount').value = '25';
  app.get('extraFundsAmount').value = '50000000000000';
  app.submit('expenseForm');
  assert.match(app.toast(), /before this cycle started/);
  app.submit('extraFundsForm');
  assert.match(app.toast(), /before this cycle started/);
  app.setDate('2026-11-16');
  app.submit('extraFundsForm');
  assert.match(app.toast(), /totals would exceed/);
  assert.deepEqual(app.writes, []);
  assert.deepEqual(app.data(), fixture);
});

test('rollover rejects conflicting dates, carries Extra Funds once and prevents stale archives', async (t) => {
  const fixture = openCycle();
  fixture.currentCycle.expenses = [{ id: 'expense-1', amount: 630, note: '', category: 'Food', date: '2026-11-21' }];
  fixture.currentCycle.extraFunds = [{ id: 'fund-1', amount: 300, note: '', date: '2026-11-22' }];
  const app = await appFixture(t, [[testKey, JSON.stringify(fixture)]]);
  app.click('modeToggle');
  app.setDate('2026-11-25');
  app.get('nextAllowance').value = '0.001';
  app.get('nextAllowance').listeners.input();
  app.submit('rolloverForm');
  assert.match(app.toast(), /positive allowance within range/);
  app.get('nextAllowance').value = '1000';
  for (const date of ['2026-11-20', '2026-11-22']) {
    app.get('nextDate').value = date;
    app.submit('rolloverForm');
    assert.match(app.toast(), /Choose a date after all entries/);
    assert.deepEqual(app.data(), fixture);
  }
  app.get('nextDate').value = '2026-11-23';
  const otherTab = JSON.stringify({ ...fixture, theme: 'light' });
  app.saved.set(testKey, otherTab);
  app.submit('rolloverForm');
  assert.match(app.toast(), /changed in another tab/);
  assert.equal(app.saved.get(testKey), otherTab);
  app.saved.set(testKey, JSON.stringify(fixture));
  app.controls.writeError = true;
  app.submit('rolloverForm');
  assert.match(app.toast(), /not saved/);
  assert.equal(app.data().history.length, 0);
  app.controls.writeError = false;
  const submitAgain = app.get('rolloverForm').listeners.submit;
  app.submit('rolloverForm');
  submitAgain({ preventDefault() {} });
  assert.match(app.toast(), /no longer current/);
  const { currentCycle, history } = app.data();
  assert.deepEqual(app.writes, [testKey]);
  assert.equal(history.length, 1);
  assert.equal(history[0].cycleLength, 7);
  assert.equal(history[0].closingBalance, 1470);
  assert.deepEqual(history[0].extraFunds, fixture.currentCycle.extraFunds);
  assert.deepEqual(currentCycle.extraFunds, []);
  assert.equal(currentCycle.transfer, 100);
  assert.equal(currentCycle.carryover, 1470);
  assert.equal(remainingBalance(currentCycle), 2370);
  assert.match(app.dashboard(), /16 Nov 2026 – 22 Nov 2026/);
  assert.doesNotMatch(app.dashboard(), /Week 2/);
});

test('CSV exports preserve totals, guard spreadsheet text and use Day 0 duration', async (t) => {
  const fixture = openCycle();
  fixture.currentCycle.expenses = [{
    id: 'expense-1', amount: 25.5, category: 'Food', note: '  =1+1,"note"', date: '2026-11-16',
  }];
  fixture.currentCycle.extraFunds = [{ id: 'fund-1', amount: 50, note: 'Extra deposit', date: '2026-11-16' }];
  fixture.history = [{
    id: 'older', receivedDate: '2026-11-01', closedDate: '2026-11-16', cycleLength: 15,
    allowance: 1000, transfer: 100, totalSpent: 910, closingBalance: -10,
    expenses: [{ id: 'closed-expense', amount: 910, category: 'Other', note: 'legacy', date: '2026-11-16' }],
  }];
  const app = await appFixture(t, [[testKey, JSON.stringify(fixture)]]);
  app.click('modeToggle');
  app.setDate('2026-11-16');
  app.click('exportExpensesButton');
  app.click('exportCyclesButton');
  const [expenses, cycles] = app.downloads;
  assert.equal(expenses.filename, 'pocketpilot-expenses-2026-11-16.csv');
  assert.equal(cycles.filename, 'pocketpilot-cycles-2026-11-16.csv');
  const expensesCSV = await expenses.blob.text();
  const cyclesCSV = await cycles.blob.text();
  assert.match(expensesCSV, /"Closed","2026-11-16","Other","legacy",910/);
  assert.match(expensesCSV, /"Current","2026-11-16","Food","'  =1\+1,""note""",25\.5/);
  assert.doesNotMatch(expensesCSV, /Extra deposit/);
  assert.match(cyclesCSV, /"2026-11-01","2026-11-16",15,"Closed",1000,100,900,910,-10/);
  assert.match(cyclesCSV, /"2026-11-16","",0,"Current",2000,200,1800,25\.5,1824\.5/);
  assert.match(app.dashboard(), /Expenses outside weekly report dates/);
});

test('successive irregular rollovers archive 10 and 15 days and carry a deficit forward', async (t) => {
  const legacy = { currentCycle: null, history: [], theme: 'dark' };
  const app = await appFixture(t, [[testKey, JSON.stringify(legacy)]]);
  app.click('modeToggle');
  app.setDate('2026-11-21');
  app.get('receivedDate').value = '2026-11-21';
  app.get('allowanceInput').value = '1000';
  app.click('startCycleButton');
  assert.match(app.dashboard(), /DAY 0/);
  app.setDate('2026-11-30');
  assert.match(app.dashboard(), /DAY 9/);
  app.get('expenseAmount').value = '1100';
  app.get('expenseCategory').value = 'Other';
  app.submit('expenseForm');
  assert.equal(remainingBalance(app.data().currentCycle), -200);
  for (const received of ['2026-12-01', '2026-12-16']) {
    app.setDate(received);
    app.get('nextAllowance').value = '1000';
    app.get('nextDate').value = received;
    app.submit('rolloverForm');
    assert.match(app.dashboard(), /DAY 0/);
  }
  const { currentCycle, history } = app.data();
  assert.deepEqual(history.map(({ cycleLength, closingBalance }) => [cycleLength, closingBalance]),
    [[10, -200], [15, 700]]);
  assert.equal(currentCycle.carryover, 700);
  assert.equal(currentCycle.transfer, 100);
  assert.equal(remainingBalance(currentCycle), 1600);
});

test('a new workspace spends the full allowance and reserves only future allowances after opt-in', async (t) => {
  const app = await appFixture(t);
  app.click('modeToggle');
  app.click('savingsOpen');
  assert.equal(app.get('savingsEnabled').checked, false);
  assert.equal(app.get('savingsRate').value, '10');
  app.click('savingsClose');
  app.setDate('2026-11-16');
  app.get('receivedDate').value = '2026-11-16';
  app.get('allowanceInput').value = '1000';
  app.click('startCycleButton');
  assert.equal(app.data().currentCycle.transfer, 0);
  app.get('goalInput').value = '70';
  app.submit('goalForm');
  app.get('extraFundsAmount').value = '200';
  app.get('extraFundsDate').value = '2026-11-16';
  app.submit('extraFundsForm');
  const before = app.data().currentCycle;
  assert.equal(before.savingsGoal, 70);
  assert.equal(remainingBalance(before), 1200);
  app.click('savingsOpen');
  app.get('savingsEnabled').checked = true;
  for (const invalid of ['', '-1', '100.01', '1.001']) {
    app.get('savingsRate').value = invalid;
    app.submit('savingsForm');
    assert.match(app.get('savingsFeedback').textContent, /percentage from 0 to 100/);
    assert.deepEqual(app.data().automaticSavings, { enabled: false, percent: 10 });
  }
  app.get('savingsRate').value = '25.25';
  app.submit('savingsForm');
  assert.deepEqual(app.data().currentCycle, before);
  assert.deepEqual(app.data().automaticSavings, { enabled: true, percent: 25.25 });
  app.setDate('2026-11-17');
  app.get('nextAllowance').value = '2000';
  app.get('nextDate').value = '2026-11-17';
  app.submit('rolloverForm');
  const { currentCycle, history } = app.data();
  assert.equal(history[0].transfer, 0);
  assert.deepEqual(history[0].extraFunds, before.extraFunds);
  assert.equal(history[0].savingsGoal, 70);
  assert.equal(history[0].closingBalance, 1200);
  assert.equal(currentCycle.carryover, 1200);
  assert.equal(currentCycle.transfer, 505);
  assert.equal(remainingBalance(currentCycle), 2695);
  app.click('savingsOpen');
  app.get('savingsEnabled').checked = false;
  app.submit('savingsForm');
  assert.deepEqual(app.data(), { ...app.data(), currentCycle, history,
    automaticSavings: { enabled: false, percent: 25.25 } });
});

test('existing preferences stay in their own workspace and stale settings cannot cross accounts', async (t) => {
  const guest = JSON.stringify(openCycle());
  const account = JSON.stringify({ revision: 1, pending: null, data: openCycle() });
  const app = await appFixture(t, [[realKey, guest], ['pocketpilot_account_v1:one', account]]);
  app.click('savingsOpen');
  assert.equal(app.get('savingsEnabled').checked, true);
  assert.equal(app.get('savingsRate').value, '10');
  app.selectCloudAccount('one');
  app.submit('savingsForm');
  assert.match(app.get('savingsFeedback').textContent, /workspace changed/);
  assert.deepEqual(app.writes, []);
  app.click('savingsOpen');
  assert.equal(app.get('savingsEnabled').checked, true);
  app.get('savingsRate').value = '100';
  app.submit('savingsForm');
  assert.equal(app.saved.get(realKey), guest);
  const queued = JSON.parse(app.saved.get('pocketpilot_account_v1:one'));
  assert.ok(queued.pending);
  assert.deepEqual(queued.data.automaticSavings, { enabled: true, percent: 100 });
  app.click('modeToggle');
  app.click('savingsOpen');
  assert.equal(app.get('savingsEnabled').checked, false);
});

test('appearance preferences save, reload, and reset only in the active mode', async (t) => {
  const fixture = openCycle();
  const real = JSON.stringify(fixture);
  const app = await appFixture(t, [[realKey, real], [testKey, real]]);
  app.click('modeToggle');
  app.click('appearanceOpen');
  assert.equal(app.get('appearanceDialog').open, true);
  app.get('appearanceTheme').value = 'light';
  app.get('appearanceAccent').value = 'teal';
  app.get('appearanceFont').value = 'extra-large';
  app.get('appearanceDensity').value = 'compact';
  app.controls.writeError = true;
  app.submit('appearanceForm');
  assert.match(app.get('appearanceFeedback').textContent, /could not be saved/);
  assert.equal(app.get('appearanceDialog').open, true);
  assert.equal(app.saved.get(testKey), real);
  app.controls.writeError = false;
  app.submit('appearanceForm');
  const appearance = { accent: 'teal', fontSize: 'extra-large', density: 'compact' };
  assert.deepEqual(app.data(), { ...fixture, theme: 'light', appearance });
  assert.deepEqual(document.documentElement.dataset, { theme: 'light', ...appearance });
  assert.equal(app.get('appearanceDialog').open, false);
  app.click('modeToggle');
  assert.equal(document.documentElement.dataset.theme, 'dark');
  app.click('modeToggle');
  assert.deepEqual(document.documentElement.dataset, { theme: 'light', ...appearance });
  app.click('appearanceOpen');
  app.click('appearanceReset');
  assert.deepEqual(app.data(), {
    ...fixture, appearance: { accent: 'violet', fontSize: 'standard', density: 'comfortable' },
  });
  assert.equal(app.saved.get(realKey), real);
  assert.deepEqual(app.writes, [testKey, testKey]);
});
