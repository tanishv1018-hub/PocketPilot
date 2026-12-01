import {
  calculateNewCycle,
  defaultAutomaticSavings,
  isSavingsPercent,
  makeCycle,
  roundMoney,
  spentTotal,
  remainingBalance,
  daySpend,
  elapsedDays,
  hasValidCycleTotals,
  isValidMoneyAmount,
} from './finance.js';
import { isISODate, normaliseData } from './backup.js';
import { weeklyReport } from './reports.js';
import { spendingAnalytics } from './analytics.js';
import { defaultAppearance, normaliseAppearance } from './appearance.js';
import { accountKey, queueAccount, readAccount } from './cloud-sync.js';
import { greeting, nextGreetingBoundary } from './profile.js';
import { recordLabels, restoreLedger, workspaceOf } from './ledger-model.js';
import { attributionInputs, attributionText, categoryOptions, escapeHTML, installWorkspaceUI, readAttribution } from './workspace-ui.js';

const STORAGE_KEY = 'pocketpilot_irregular_cycles_v1';
const TEST_STORAGE_KEY = 'pocketpilot_test_cycles_v1';
const realTodayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
let testMode = false;
let simulatedDate = realTodayISO();
const todayISO = () => testMode ? simulatedDate : realTodayISO();
let cloudUser = null;
let displayName = '';
let greetingTimer;
const activeStorageKey = () => testMode ? TEST_STORAGE_KEY : cloudUser ? accountKey(cloudUser) : STORAGE_KEY;
let cloudChanged = () => {};
const fmt = (value) => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 2,
}).format(Number(value) || 0);
const freshData = () => ({
  currentCycle: null, history: [], theme: 'dark', automaticSavings: defaultAutomaticSavings,
});
// A saved ledger without this field used the original 10% allocation.
const savingsPreference = () => data.automaticSavings ?? { ...defaultAutomaticSavings, enabled: true };
const savingsPercent = () => {
  const { enabled, percent } = savingsPreference();
  return enabled ? percent : 0;
};

let storage;
let data = loadData();
let toastTimer;

function nextISODate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function loadData() {
  storage = { key: activeStorageKey(), raw: undefined, locked: false, message: '' };
  try {
    storage.raw = localStorage.getItem(storage.key) ?? null;
  } catch {
    storage.message = 'PocketPilot could not read browser storage. Reload when storage is available before making changes.';
    return freshData();
  }
  if (storage.raw === null) return freshData();
  try {
    return !testMode && cloudUser ? readAccount(storage.raw).data : normaliseData(JSON.parse(storage.raw));
  } catch {
    storage.locked = true;
    storage.message = 'PocketPilot could not read the saved records. Restore a valid backup to recover.';
    return freshData();
  }
}

function saveData(nextData, successMessage, { restore = false, refresh = true, focus } = {}) {
  const fail = (message) => {
    storage.message = message;
    renderStorageStatus();
    notify(message, true);
    return false;
  };
  if (storage.raw === undefined) {
    return fail('Changes were not saved. Reload when browser storage is available and try again.');
  }
  if (storage.locked && !restore) {
    return fail('Changes were not saved. Restore a valid backup to recover the saved records first.');
  }
  if (nextData.currentCycle && !hasValidCycleTotals(nextData.currentCycle)) {
    notify('Changes were not saved because the cycle totals would exceed the supported amount range.', true);
    return false;
  }
  let raw;
  try {
    if ((localStorage.getItem(storage.key) ?? null) !== storage.raw) {
      return fail('Changes were not saved. Records changed in another tab. Reload this tab and try again.');
    }
    const account = !testMode && cloudUser;
    raw = JSON.stringify(account ? queueAccount(readAccount(storage.raw), nextData) : nextData);
    localStorage.setItem(storage.key, raw);
  } catch {
    return fail('Changes were not saved. Check browser storage and try again.');
  }
  storage.raw = raw;
  storage.locked = false;
  storage.message = '';
  data = nextData;
  if (refresh) render();
  else renderStorageStatus();
  if (focus) document.getElementById(focus)?.focus?.({ preventScroll: true });
  if (successMessage) notify(successMessage);
  if (!testMode && cloudUser) cloudChanged();
  return true;
}

export function attachCloud(onChange) { cloudChanged = onChange; }

export function captureExcelContext({ bookId, filters, filterLabel } = {}) {
  if (storage.locked || storage.raw === undefined) throw new Error('The current ledger cannot be read for export.');
  const activeStorage = storage;
  const currentBookId = workspaceOf(data).bookId;
  const archived = bookId && bookId !== currentBookId
    ? workspaceOf(data).archives.find(({ id }) => id === bookId) : null;
  if (bookId && bookId !== currentBookId && !archived) throw Error('This book is no longer available.');
  return {
    ledger: structuredClone(archived ?? data),
    today: archived?.date ?? todayISO(),
    mode: testMode ? 'test' : 'real',
    archiveDate: archived?.date,
    filters,
    filterLabel,
    isCurrent: () => storage === activeStorage && workspaceOf(data).bookId === currentBookId &&
      (!archived || workspaceOf(data).archives.some(({ id }) => id === archived.id)),
  };
}

export function selectCloudAccount(id) {
  if (id === cloudUser) return;
  cloudUser = id;
  displayName = '';
  if (!testMode) {
    data = loadData();
    render();
    document.getElementById('toast').textContent = '';
  }
  selectCloudProfile(id, '');
}

export function selectCloudProfile(id, name) {
  if (id !== cloudUser) return;
  displayName = id ? name : '';
  refreshGreeting();
}

function refreshGreeting() {
  clearTimeout(greetingTimer);
  const heading = document.getElementById('dashboardGreeting');
  if (!heading) return;
  const now = new Date();
  heading.textContent = greeting(displayName, now);
  if (displayName) greetingTimer = setTimeout(refreshGreeting, nextGreetingBoundary(now) - now);
}

export function refreshCloudAccount(id) {
  if (!testMode && cloudUser === id && (localStorage.getItem(storage.key) ?? null) !== storage.raw) {
    const previous = JSON.stringify(data);
    data = loadData();
    if (JSON.stringify(data) !== previous) render();
    else renderStorageStatus();
  }
}

export function importGuestLedger(id) {
  if (testMode || cloudUser !== id || storage.raw !== null ||
      (localStorage.getItem(accountKey(id)) ?? null) !== null) {
    throw new Error('Guest import is available only for an empty cloud account in Real Mode.');
  }
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) throw new Error('There are no guest records to import.');
  const guest = normaliseData(JSON.parse(raw));
  return saveData(guest, 'Guest records copied. Synchronization is pending.');
}

function notify(message, isError = false, announcedInline = false) {
  const element = document.getElementById('toast');
  element.ariaHidden = announcedInline ? 'true' : null;
  element.textContent = message;
  element.classList.toggle('error', isError);
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), isError ? 5500 : 3000);
}

function formError(feedbackId, inputId, message, invalid = true) {
  const feedback = document.getElementById(feedbackId);
  const input = document.getElementById(inputId);
  feedback.textContent = message;
  if (invalid) input.ariaInvalid = 'true';
  input.focus?.();
  input.addEventListener('input', () => {
    feedback.textContent = '';
    input.ariaInvalid = null;
  }, { once: true });
  notify(message, true, true);
}

function dateLabel(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

function setTheme() {
  const { accent, fontSize, density } = normaliseAppearance(data.appearance);
  document.documentElement.dataset.theme = data.theme;
  document.documentElement.dataset.accent = accent;
  document.documentElement.dataset.fontSize = fontSize;
  document.documentElement.dataset.density = density;
  document.querySelector('meta[name="theme-color"]').content = data.theme === 'dark' ? '#101010' : '#f7f7f7';
  const toggle = document.getElementById('themeToggle');
  toggle.textContent = data.theme === 'dark' ? '☼' : '☾';
  toggle.ariaLabel = data.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
}

document.getElementById('themeToggle').addEventListener('click', () => {
  if (saveData({ ...data, theme: data.theme === 'dark' ? 'light' : 'dark' }, '', { refresh: false })) setTheme();
});

const appearanceDialog = document.getElementById('appearanceDialog');
const savingsDialog = document.getElementById('savingsDialog');
const savingsEnabled = document.getElementById('savingsEnabled');
const savingsRate = document.getElementById('savingsRate');
const savingsFeedback = document.getElementById('savingsFeedback');
let savingsWorkspace;

function showSavingsRate() {
  document.getElementById('savingsRateField').hidden = !savingsEnabled.checked;
}

document.getElementById('savingsOpen').addEventListener('click', () => {
  const { enabled, percent } = savingsPreference();
  savingsWorkspace = storage.key;
  savingsEnabled.checked = enabled;
  savingsRate.value = String(percent);
  savingsRate.ariaInvalid = null;
  savingsFeedback.textContent = '';
  document.getElementById('savingsScope').textContent = testMode ? 'Test Mode only.' :
    cloudUser ? 'This preference synchronizes with your account.' : 'This preference stays in this guest workspace.';
  showSavingsRate();
  // Close the menu so the updated receipt preview is visible after saving.
  document.getElementById('workspaceTools').open = false;
  savingsDialog.showModal();
});
savingsEnabled.addEventListener('change', showSavingsRate);
document.getElementById('savingsClose').addEventListener('click', () => savingsDialog.close());
savingsDialog.addEventListener('close', () => document.querySelector('#workspaceTools summary')?.focus?.());
document.getElementById('savingsForm').addEventListener('submit', (event) => {
  event.preventDefault();
  if (storage.key !== savingsWorkspace) {
    savingsFeedback.textContent = 'The workspace changed. Close and reopen these settings to edit its preference.';
    return;
  }
  const enabled = savingsEnabled.checked;
  const percent = enabled ? savingsRate.valueAsNumber : savingsPreference().percent;
  if (!isSavingsPercent(percent)) {
    formError('savingsFeedback', 'savingsRate', 'Enter a percentage from 0 to 100, with up to two decimal places.');
    return;
  }
  if (!saveData({ ...data, automaticSavings: { enabled, percent } }, 'Automatic Savings preference saved.', { refresh: false })) {
    savingsFeedback.textContent = storage.message || 'The preference could not be saved.';
    return;
  }
  savingsDialog.close();
  for (const id of ['allowanceInput', 'nextAllowance']) {
    document.getElementById(id)?.dispatchEvent(new Event('input'));
  }
});

const appearanceField = (id) => document.getElementById(id);
document.getElementById('appearanceOpen').addEventListener('click', () => {
  const { accent, fontSize, density } = normaliseAppearance(data.appearance);
  appearanceField('appearanceTheme').value = data.theme;
  appearanceField('appearanceAccent').value = accent;
  appearanceField('appearanceFont').value = fontSize;
  appearanceField('appearanceDensity').value = density;
  appearanceField('appearanceFeedback').textContent = '';
  appearanceDialog.showModal();
});
appearanceField('appearanceCancel').addEventListener('click', () => appearanceDialog.close());

function saveAppearance(theme, appearance, message) {
  if (saveData({ ...data, theme, appearance }, message, { refresh: false })) {
    setTheme();
    appearanceDialog.close();
  } else {
    appearanceField('appearanceFeedback').textContent = 'Appearance could not be saved. ' + storage.message;
  }
}

appearanceField('appearanceReset').addEventListener('click', () => {
  saveAppearance('dark', defaultAppearance, 'Default appearance restored.');
});
appearanceField('appearanceForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const theme = appearanceField('appearanceTheme').value === 'light' ? 'light' : 'dark';
  const appearance = normaliseAppearance({
    accent: appearanceField('appearanceAccent').value,
    fontSize: appearanceField('appearanceFont').value,
    density: appearanceField('appearanceDensity').value,
  });
  saveAppearance(theme, appearance, 'Appearance saved.');
});

document.getElementById('exportButton').addEventListener('click', () => exportBackup());

document.getElementById('exportExpensesButton')
  .addEventListener('click', exportExpensesCSV);

document.getElementById('exportCyclesButton')
  .addEventListener('click', exportCyclesCSV);

document.getElementById('importButton').addEventListener('click', () => {
  document.getElementById('importFile').click();
});
document.getElementById('importFile').addEventListener('change', importBackup);

// Test mode uses a completely separate browser-storage key and a simulated date.
document.getElementById('modeToggle').addEventListener('click', () => {
  testMode = !testMode;
  data = loadData();
  if (testMode) {
    simulatedDate = realTodayISO();
    const dateControl = document.getElementById('simulatedDate');
    dateControl.value = simulatedDate;
    dateControl.classList.remove('hidden');
    document.getElementById('modeToggle').textContent = 'Exit Test Mode';
    document.getElementById('modeToggle').classList.add('test-active');
    notify(storage.message || 'Test Mode on. Test data is separate from your real records.');
  } else {
    document.getElementById('simulatedDate').classList.add('hidden');
    document.getElementById('modeToggle').textContent = 'Test Mode';
    document.getElementById('modeToggle').classList.remove('test-active');
    notify(storage.message || 'Back to Real Mode.');
  }
  render();
});
document.getElementById('simulatedDate').addEventListener('change', (event) => {
  if (!testMode || !isISODate(event.target.value)) return;
  simulatedDate = event.target.value;
  render();
  notify(`Test date changed to ${dateLabel(simulatedDate)}.`);
});

function exportBackup(bookId) {
  if (storage.locked || storage.raw === undefined) {
    notify('The saved records could not be read, so a backup cannot be exported.');
    return;
  }
  const workspace = workspaceOf(data);
  const archived = bookId && bookId !== workspace.bookId ? workspace.archives.find(({ id }) => id === bookId) : null;
  if (bookId && bookId !== workspace.bookId && !archived) throw Error('This book is no longer available.');
  const snapshot = bookId ? {
    ...data, currentCycle: archived ? archived.currentCycle : data.currentCycle, history: archived?.history ?? data.history,
    workspace: { ...workspace, bookId, archives: [] },
  } : data;
  const backup = {
    app: 'PocketPilot',
    version: snapshot.workspace ? 2 : 1,
    mode: testMode ? 'test' : 'real',
    exportedAt: new Date().toISOString(),
    ...snapshot,
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `pocketpilot-backup-${archived ? 'archived-' + archived.id.replace(/[^a-z0-9-]/gi, '_') + '-' : ''}${todayISO()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  notify('Backup download requested. Keep the file somewhere safe.');
}


function csvValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  const text = String(value ?? '');
  const safe = /^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

function downloadCSV(filename, headers, rows) {
  const csv = [
    headers.map(csvValue).join(','),
    ...rows.map((row) => row.map(csvValue).join(','))
  ].join('\r\n');

  const blob = new Blob(['\uFEFF' + csv], {
    type: 'text/csv;charset=utf-8;'
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;

  document.body.appendChild(link);
  link.click();
  link.remove();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportExpensesCSV() {
  const cycles = [
    ...data.history.map((cycle) => ({
      ...cycle,
      status: 'Closed'
    })),
    ...(data.currentCycle ? [{
      ...data.currentCycle,
      closedDate: '',
      status: 'Current'
    }] : [])
  ];

  const rows = cycles.flatMap((cycle) =>
    (cycle.expenses || []).map((expense) => [
      cycle.receivedDate,
      cycle.closedDate || '',
      cycle.status,
      expense.date,
      expense.category,
      expense.note || '',
      expense.amount, expense.member?.name ?? 'Not Specified', expense.paymentMethod?.name ?? 'Not Specified'
    ])
  );

  if (!rows.length) {
    notify('No expenses available to export.');
    return;
  }

  downloadCSV(
    `pocketpilot-expenses-${todayISO()}.csv`,
    ['Cycle received', 'Cycle closed', 'Cycle status',
      'Expense date', 'Category', 'Note', 'Amount (INR)', 'Family member', 'Payment method'],
    rows
  );

  notify('Expenses CSV download requested.');
}

function exportCyclesCSV() {
  const cycles = [
    ...data.history.map((cycle) => ({
      ...cycle,
      status: 'Closed'
    })),
    ...(data.currentCycle ? [{
      ...data.currentCycle,
      closedDate: '',
      cycleLength: elapsedDays(data.currentCycle.receivedDate, todayISO()),
      totalSpent: spentTotal(data.currentCycle),
      closingBalance: remainingBalance(data.currentCycle),
      status: 'Current'
    }] : [])
  ];

  if (!cycles.length) {
    notify('No allowance cycles available to export.');
    return;
  }

  const rows = cycles.map((cycle) => [
    cycle.receivedDate,
    cycle.closedDate || '',
    cycle.cycleLength,
    cycle.status,
    cycle.allowance,
    cycle.transfer,
    cycle.spendableBase ?? roundMoney(cycle.allowance - cycle.transfer),
    cycle.totalSpent,
    cycle.closingBalance, cycle.member?.name ?? 'Not Specified', cycle.paymentMethod?.name ?? 'Not Specified'
  ]);

  downloadCSV(
    `pocketpilot-cycles-${todayISO()}.csv`,
    ['Received date', 'Closed date', 'Cycle length (days)',
      'Status', 'Allowance (INR)', 'Transfer (INR)',
      'Spendable baseline (INR)', 'Total spent (INR)',
      'Closing balance (INR)', 'Family member', 'Payment method'],
    rows
  );

  notify('Cycle history CSV download requested.');
}

async function importBackup(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const destination = storage;
  try {
    const contents = await file.text();
    if (storage !== destination) throw new Error('Mode changed while reading the backup. Select it again in the matching mode.');
    let parsed;
    try {
      parsed = JSON.parse(contents);
    } catch {
      throw new Error('This file is not valid JSON. Choose a PocketPilot backup.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('This file is not a valid PocketPilot backup.');
    if (parsed.app && parsed.app !== 'PocketPilot') throw new Error('This backup was not created by PocketPilot.');
    if (parsed.version !== undefined && ![1, 2].includes(parsed.version)) throw new Error('This backup version is not supported.');
    const currentMode = testMode ? 'test' : 'real';

    if (parsed.mode !== currentMode) {
      const backupMode = parsed.mode === 'test' ? 'Test Mode' : parsed.mode === 'real' ? 'Real Mode' : 'unknown mode';
      throw new Error(`This backup belongs to ${backupMode}. Switch to the matching mode before restoring.`);
    }
    const restored = restoreLedger(data, normaliseData(parsed), todayISO());
    if (!window.confirm(`Restore this ${testMode ? 'Test' : 'Real'} Mode backup? The backup’s active records and saved preferences will be used. Existing archives and local deletion markers are kept.`)) return;
    saveData(restored, 'Backup restored successfully.', { restore: true });
  } catch (error) {
    notify(error.message || 'Could not restore this backup.', true);
  } finally {
    event.target.value = '';
  }
}

function workspaceStorageDescription() {
  if (testMode) return 'Simulated records are stored separately in this browser and stay local.';
  if (cloudUser) return 'Account records are stored in this browser and sync to Supabase when online.';
  return 'Guest records are stored in this browser.';
}

function renderStorageStatus() {
  const status = document.getElementById('storageStatus');
  document.getElementById('storageMode').textContent = testMode ? 'Test workspace' : cloudUser ? 'Account workspace' : 'Guest workspace';
  status.textContent = (testMode ? 'TEST MODE. ' : '') + (storage.message ||
    `${workspaceStorageDescription()} Export a backup regularly. PocketPilot does not connect to banks or move money.`);
}

function render() {
  workspaceUI.refresh();
  setTheme();
  renderStorageStatus();
  document.body.classList.toggle('test-mode', testMode);
  const cycle = data.currentCycle;
  document.getElementById('cyclePill').textContent = cycle ? `Cycle started ${dateLabel(cycle.receivedDate)}` : 'New allowance cycle';
  if (cycle) renderDashboard(cycle);
  else renderSetup();
  refreshGreeting();
}

function uiIcon(name) {
  return `<svg class="ui-icon" aria-hidden="true" focusable="false"><use href="icons/ui.svg#${name}"></use></svg>`;
}

const walletLogo = '<span class="ui-icon wallet-mark" aria-hidden="true"></span>';

function renderSetup() {
  document.getElementById('appContent').innerHTML = `
    <section class="setup onboarding-grid">
      <div class="onboarding-hero" id="dashboardHome" tabindex="-1">
        <div class="orbit-mark" aria-hidden="true">${walletLogo}</div>
        <div class="brand-lockup">${walletLogo} PocketPilot</div>
        <div class="onboarding-copy"><h1>Plan your first<br> allowance cycle.</h1><p>Your allowance, spending, and savings in one workspace.</p></div>
      </div>
      <section class="panel onboarding-form">
        <div class="panel-heading"><div><h2>Start your first cycle</h2><div class="panel-desc">Enter your allowance and when you received it.</div></div></div>
        <form id="intakeForm" class="form-grid" novalidate>
          <div class="field"><label for="allowanceInput">Allowance received (₹)</label><input id="allowanceInput" aria-describedby="intakeFeedback" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="e.g. 10000" required></div>
          <div class="field"><label for="receivedDate">Date received</label><input id="receivedDate" aria-describedby="intakeFeedback" type="date" max="${todayISO()}" value="${todayISO()}" required></div>
          ${attributionInputs('intake', workspaceOf(data))}
          <div class="full setup-note" id="intakePreview"></div>
          <p class="form-feedback full" id="intakeFeedback" role="alert"></p>
          <div class="form-actions"><span class="fineprint">The app records the transfer; it does not move money between bank accounts.</span><button class="primary-btn" id="startCycleButton" type="submit">Start allowance cycle</button></div>
        </form>
      </section>
      <section class="panel onboarding-note">${uiIcon('wallet')}<div><h3>Optional savings</h3><p>Choose how much of future allowances to set aside in Tools → Preferences → Automatic Savings.</p></div></section>
      <section class="panel onboarding-note">${uiIcon('lock')}<div><h3>Storage and backups</h3><p>${workspaceStorageDescription()} Make a JSON backup whenever you need one.</p></div></section>
    </section>`;

  const amount = document.getElementById('allowanceInput');
  const updatePreview = () => {
    const value = Number(amount.value);
    const percent = savingsPercent();
    const calculation = isValidMoneyAmount(value) && value > 0 ? calculateNewCycle(value, 0, percent) : null;
    document.getElementById('intakePreview').textContent = calculation
      ? `Reserved savings (${percent}%): ${fmt(calculation.transfer)} · Starting spendable balance: ${fmt(calculation.spendableBase)}`
      : percent ? `${percent}% of this allowance will be reserved for savings.` : 'The full allowance will be available to spend.';
  };
  amount.addEventListener('input', updatePreview);
  updatePreview();
  const startCycle = (event) => {
    event?.preventDefault();
    const value = Number(amount.value);
    const date = document.getElementById('receivedDate').value;
    if (!isValidMoneyAmount(value) || value <= 0) {
      formError('intakeFeedback', 'allowanceInput', 'Enter a positive allowance within range, with up to two decimal places.');
      return;
    }
    if (!isISODate(date) || date > todayISO()) {
      formError('intakeFeedback', 'receivedDate', 'Enter a valid received date on or before today.');
      return;
    }
    saveData({ ...data, currentCycle: { ...makeCycle(value, date, 0, savingsPercent()),
      ...readAttribution('intake', workspaceOf(data)) } }, 'Your allowance cycle has started.', { focus: 'dashboardHome' });
  };
  document.getElementById('intakeForm').addEventListener('submit', startCycle);
  document.getElementById('startCycleButton').addEventListener('click', startCycle);
}

function renderDashboard(cycle) {
  const spent = spentTotal(cycle);
  const remaining = remainingBalance(cycle);
  const totalSpendable = roundMoney(remaining + spent);
  const todaySpend = daySpend(cycle, todayISO());
  const days = elapsedDays(cycle.receivedDate, todayISO());
  const usage = totalSpendable > 0 ? Math.min(100, spent / totalSpendable * 100) : (spent > 0 ? 100 : 0);
  const balanceClass = remaining >= 0 ? 'balance-positive' : 'balance-negative';
  const expenseRows = cycle.expenses.slice().sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id)).map((expense) => {
    return `<div class="expense-row"><div class="expense-symbol" aria-hidden="true">${uiIcon('arrow-out')}</div><div class="expense-info"><div class="expense-name">${escapeHTML(expense.category)}${expense.note ? ' · ' + escapeHTML(expense.note) : ''}</div><div class="expense-meta">${dateLabel(expense.date)}${attributionText(expense) ? ' · ' + escapeHTML(attributionText(expense)) : ''}</div></div><div class="expense-price">${fmt(expense.amount)}</div><button class="delete-btn" type="button" data-delete="${escapeHTML(expense.id)}" aria-label="Delete expense">${uiIcon('close')}</button></div>`;
  }).join('');
  const extraFundsRows = (cycle.extraFunds || [])
  .slice()
  .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  .map((fund) => {
    return `
      <div class="expense-row">
        <div class="expense-symbol" aria-hidden="true">${uiIcon('plus')}</div>

        <div class="expense-info">
          <div class="expense-name">
            ${escapeHTML(fund.note || 'Additional money')}
          </div>
          <div class="expense-meta">
            ${dateLabel(fund.date)}
          </div>
        </div>

        <div class="expense-price">
          +${fmt(fund.amount)}
        </div>

        <button
          class="delete-btn"
          type="button"
          data-delete-fund="${escapeHTML(fund.id)}"
          aria-label="Delete extra funds"
        >${uiIcon('close')}</button>
      </div>
    `;
  }).join('');
  const goal = Number(cycle.savingsGoal) || 0;
  const goalProgress = goal > 0 ? Math.min(100, Math.max(0, remaining) / goal * 100) : 0;

  const today = todayISO();
  const analytics = spendingAnalytics(cycle, data.history, today);
  const reports = [...data.history, cycle].map((item) => weeklyReport(item, today));
  const weeklyReports = reports.flatMap(({ periods }) => periods);
  const outsideWeeklyReports = reports.flatMap(({ outside }) => outside);

  document.getElementById('appContent').innerHTML = `
    <section class="hero" id="dashboardHome" tabindex="-1">
      <div><h1 id="dashboardGreeting">${escapeHTML(greeting(displayName))}</h1><p class="subhead">Current cycle started ${dateLabel(cycle.receivedDate)}</p></div>
      <button class="secondary-btn" id="rolloverOpen" type="button" aria-controls="rolloverPanel" aria-expanded="false">Start new cycle</button>
    </section>
    <div class="bento-overview" aria-label="Allowance cycle overview">
      <article class="summary-card balance-card">
        <div class="balance-orbit" aria-hidden="true">${walletLogo}</div>
        <div class="summary-top"><span class="summary-label">Remaining spendable balance</span></div>
        <div class="summary-value ${balanceClass}">${fmt(remaining)}</div>
        <div class="summary-note">${remaining >= 0 ? 'Available to spend or keep' : 'Overspent — deficit carries forward'}</div>
        <div class="quick-actions">
          <a class="quick-primary" href="#expenseSection">${uiIcon('plus')} Log expense</a>
          <a href="#extraFundsSection">${uiIcon('arrow-down')} Add funds</a>
        </div>
        ${renderBalanceTrend(analytics.recentDays)}
      </article>
        <section class="panel cycle-card">
          <div class="panel-heading"><div><h2>${uiIcon('clock')} Your allowance cycle</h2><div class="panel-desc">A flexible cycle that ends when your next allowance arrives.</div></div><span class="tiny-badge">DAY ${days}</span></div>
          <div class="cycle-details">
            <div class="detail-tile"><div class="detail-label">Received date</div><div class="detail-value">${dateLabel(cycle.receivedDate)}</div></div>
            <div class="detail-tile"><div class="detail-label">Spendable baseline</div><div class="detail-value">${fmt(cycle.spendableBase)}</div></div>
            <div class="detail-tile"><div class="detail-label">Previous carryover</div><div class="detail-value ${cycle.carryover < 0 ? 'balance-negative' : 'balance-positive'}">${cycle.carryover > 0 ? '+' : ''}${fmt(cycle.carryover)}</div></div>
          </div>
          <div class="progress-wrap"><div class="progress-meta"><span>Spendable amount used</span><strong>${usage.toFixed(0)}%</strong></div><div class="track"><div class="fill ${remaining < 0 ? 'red' : ''}" style="width:${usage}%"></div></div><div class="progress-meta" style="margin-top:8px"><span>${fmt(spent)} spent</span><span class="${remaining < 0 ? 'balance-negative' : ''}">${fmt(remaining)} remaining</span></div></div>
          ${remaining < 0 ? `<div class="negative-callout">You are ${fmt(Math.abs(remaining))} over the available balance. This deficit will reduce your next cycle's starting balance.</div>` : `<div class="positive-callout">You have ${fmt(remaining)} left in this cycle. Any amount remaining when you close the cycle will carry forward.</div>`}
          <div class="hint">Automatic Savings sets aside a portion of new allowances only. Carryover and Extra Funds stay fully spendable.</div>
        </section>
      <article class="summary-card bento-metric metric-highlight" data-metric="allowance">${uiIcon('wallet')}<div class="summary-label">Allowance received</div><div class="summary-value">${fmt(cycle.allowance)}</div><div class="summary-note">Received ${dateLabel(cycle.receivedDate)}</div></article>
      <article class="summary-card bento-metric" data-metric="reserved">${uiIcon('lock')}<div class="summary-label">Reserved savings</div><div class="summary-value">${fmt(cycle.transfer)}</div><div class="summary-note">Recorded at the start of this cycle</div></article>
      <article class="summary-card bento-metric" data-metric="spent">${uiIcon('arrow-out')}<div class="summary-label">Total spent</div><div class="summary-value">${fmt(spent)}</div><div class="summary-note">${cycle.expenses.length} expense${cycle.expenses.length === 1 ? '' : 's'} this cycle</div></article>
      <article class="summary-card bento-metric metric-highlight" data-metric="funds">${uiIcon('arrow-down')}<div class="summary-label">Extra Funds</div><div class="summary-value">${fmt(roundMoney(cycle.extraFunds.reduce((sum, fund) => sum + Number(fund.amount), 0)))}</div><div class="summary-note">${cycle.extraFunds.length} recorded this cycle</div></article>
    </div>
    <div class="bento-work">
        <section class="panel" id="expenseSection" tabindex="-1">
          <div class="panel-heading"><div><h2>Log a daily expense</h2><div class="panel-desc">Record what you spend. Your balance updates right away.</div></div></div>
          <form id="expenseForm" novalidate class="expense-form">
            <div class="field"><label for="expenseAmount">Amount (₹)</label><input id="expenseAmount" type="number" inputmode="decimal" aria-describedby="expenseFeedback" min="0.01" step="0.01" placeholder="120" required></div>
            <div class="field"><label for="expenseCategory">Category</label><select id="expenseCategory">${categoryOptions()}</select></div>
            <div class="field note"><label for="expenseNote">Short note</label><input id="expenseNote" type="text" maxlength="70" placeholder="e.g. College commute"></div>
            ${attributionInputs('expense', workspaceOf(data))}
            <button class="primary-btn" type="submit">Add expense</button>
            <p id="expenseFeedback" class="form-feedback full" role="alert"></p>
          </form>

        </section>

<section class="panel" id="extraFundsSection" tabindex="-1">
  <div class="panel-heading">
    <div>
      <h2>Add extra funds</h2>
      <div class="panel-desc">
        Record additional money received outside your regular allowance.
        The full amount is added to your spendable balance.
      </div>
    </div>
  </div>

  <form id="extraFundsForm" novalidate class="expense-form">
    <div class="field">
      <label for="extraFundsAmount">Amount (₹)</label>
      <input id="extraFundsAmount"
             type="number" inputmode="decimal" aria-describedby="fundFeedback"
             min="0.01"
             step="0.01"
             placeholder="e.g. 500"
             required>
    </div>

    <div class="field note">
      <label for="extraFundsNote">Short note</label>
      <input id="extraFundsNote"
             type="text"
             maxlength="70"
             placeholder="e.g. Money from parents">
    </div>

    ${attributionInputs('extra', workspaceOf(data))}
    <button class="primary-btn" type="submit">
      Add funds
    </button>
    <p id="fundFeedback" class="form-feedback full" role="alert"></p>
  </form>
  <div class="expense-list">
  <div class="list-head">
    <span>EXTRA FUNDS HISTORY</span>
    <span>${(cycle.extraFunds || []).length} total</span>
  </div>
  ${extraFundsRows || '<div class="empty">No extra funds added yet.</div>'}
</div>
</section>

      <section class="panel latest-card" aria-labelledby="transactionsTitle">
        <div class="panel-heading"><h2 id="transactionsTitle">${uiIcon('activity')} Recent transactions</h2></div>
          <div class="expense-list"><div class="list-head"><span>THIS CYCLE'S EXPENSES</span><span>${cycle.expenses.length} total</span></div>${expenseRows || '<div class="empty">No expenses logged yet. Add your first expense above.</div>'}</div>
      </section>
        <section class="panel today-bento">
          <div class="panel-heading"><div><h2>Today's summary</h2><div class="panel-desc">A quick look at spending today.</div></div><span class="tiny-badge">${dateLabel(todayISO())}</span></div>
          <div class="today-card">${todaySpend === 0 ? '<div class="no-expense">No expense today!</div>' : '<div><div class="today-caption">Total spent today</div><div class="today-total">' + fmt(todaySpend) + '</div></div>'}<div style="text-align:right"><div class="today-total">${cycle.expenses.filter((expense) => expense.date === todayISO()).length}</div><div class="today-caption">transactions</div></div></div>
        </section>
        <section class="panel goal-bento">
          <div class="panel-heading"><div><h2>${uiIcon('goal')} Cycle savings goal</h2><div class="panel-desc">Your personal target, separate from Automatic Savings.</div></div></div>
          <form id="goalForm" novalidate class="form-grid">
            <div class="field full"><label for="goalInput">Target savings for this cycle (₹)</label><input id="goalInput" type="number" inputmode="decimal" aria-describedby="goalFeedback" min="0" step="0.01" value="${goal || ''}" placeholder="e.g. 3000"></div>
            <p id="goalFeedback" class="form-feedback full" role="alert"></p>
            <div class="form-actions"><span class="fineprint">The goal is a target, not another deduction.</span><button class="primary-btn" type="submit">Save goal</button></div>
          </form>
          <div class="goal-box" style="margin-top:15px">${goal > 0 ? `<div class="goal-row"><span class="today-caption">Unspent balance compared with goal</span><span class="goal-amount">${goalProgress.toFixed(0)}%</span></div><div class="goal-progress"><div class="goal-fill" style="width:${goalProgress}%"></div></div><div class="goal-row"><span class="today-caption">${fmt(Math.max(0, remaining))} of ${fmt(goal)}</span><span class="today-caption">${remaining >= goal ? 'Target reached' : 'Keep your balance unspent'}</span></div>` : '<div class="hint">Set a target to see how your current unspent balance compares with it.</div>'}</div>
        </section>
        <section class="panel hidden" id="rolloverPanel">
          <div class="panel-heading"><div><h2>Close this cycle</h2><div class="panel-desc">Enter your next allowance when it arrives.</div></div></div>
          <div class="rollover-box">
            <div class="rollover-line"><span>Closing cycle result</span><strong class="${remaining < 0 ? 'balance-negative' : 'balance-positive'}">${remaining > 0 ? '+' : ''}${fmt(remaining)}</strong></div>
            <div class="rollover-line"><span>${remaining >= 0 ? 'Surplus carried forward' : 'Deficit carried forward'}</span><strong>${fmt(remaining)}</strong></div>
            <form id="rolloverForm" novalidate class="form-grid" style="margin-top:12px">
              <div class="field"><label for="nextAllowance">New allowance (₹)</label><input id="nextAllowance" type="number" inputmode="decimal" aria-describedby="rolloverFeedback" min="0.01" step="0.01" placeholder="e.g. 8000" required></div>
              <div class="field"><label for="nextDate">Date received</label><input id="nextDate" type="date" min="${nextISODate(cycle.receivedDate)}" max="${todayISO()}" value="${todayISO()}" required aria-describedby="rolloverDateHint rolloverFeedback"><span class="hint" id="rolloverDateHint">Choose a date after all expenses and Extra Funds in this cycle.</span></div>
              ${attributionInputs('rollover', workspaceOf(data))}
              <div class="full rollover-result" id="rolloverPreview"><div class="rollover-line"><span>Enter the new allowance to preview your starting balance.</span></div></div>
              <p id="rolloverFeedback" class="form-feedback full" role="alert"></p>
              <div class="form-actions"><button class="secondary-btn" id="cancelRollover" type="button">Cancel</button><button class="primary-btn" type="submit">Confirm & start new cycle</button></div>
            </form>
          </div>
        </section>
    </div>

    <section class="panel analytics-panel" id="analyticsSection" tabindex="-1" aria-labelledby="analyticsTitle">
      <h2 id="analyticsTitle">Spending analytics</h2>
      ${renderAnalytics(analytics)}
      <section class="analytics-block" aria-labelledby="weeklyTitle">
        <h3 id="weeklyTitle">Weekly spending reports</h3>
        <div class="weekly-reports">
    ${weeklyReports.length ? weeklyReports.map((week) => `
      <div class="detail-tile"
           style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">

        <div>
          <strong>Week ${week.weekNumber}</strong>
          <div class="hint">
            ${dateLabel(week.startDate)} – ${dateLabel(week.endDate)}
          </div>
          <div class="hint">
  Allowance cycle started: ${dateLabel(week.cycleStartDate)}
</div>
        </div>

        <strong>${fmt(week.total)}</strong>
      </div>
    `).join('') : `
      <div class="empty">No weekly reports available yet.</div>
    `}
    ${outsideWeeklyReports.length ? `
      <div class="detail-tile">
        <strong>Expenses outside weekly report dates</strong>
        <div class="hint">These expenses are still counted in spending totals and included in the Expenses CSV.</div>
        ${outsideWeeklyReports.map((entry) => `
          <div class="hint">${dateLabel(entry.date)} · Cycle started ${dateLabel(entry.cycleStartDate)} · ${fmt(entry.total)}</div>
        `).join('')}
      </div>
    ` : ''}
        </div>
      </section>
    </section>

    <section class="panel history-panel" id="historySection" tabindex="-1" aria-labelledby="historyTitle">
      <div class="panel-heading"><div><h2 id="historyTitle">Previous allowance cycles</h2><div class="panel-desc">Closed cycles and their final balances.</div></div></div>
      ${data.history.length ? `<div class="history-list">${data.history.slice().reverse().map((entry) => `
        <div class="history-item">
          <div class="history-top"><span>${dateLabel(entry.receivedDate)} → ${dateLabel(entry.closedDate)}</span><span class="${entry.closingBalance < 0 ? 'balance-negative' : 'balance-positive'}">${entry.closingBalance > 0 ? '+' : ''}${fmt(entry.closingBalance)}</span></div>
          <div class="history-meta">${escapeHTML(entry.cycleLength)} days · Allowance ${fmt(entry.allowance)} · Spent ${fmt(entry.totalSpent)} · ${entry.closingBalance >= 0 ? 'Surplus' : 'Overspent'}</div>
        </div>
      `).join('')}</div>` : '<p class="empty">Your closed cycles will appear here after your first rollover.</p>'}
    </section>
  `;
  bindDashboardEvents(cycle);
}

function renderBalanceTrend(days) {
  const max = Math.max(...days.map(({ total }) => total));
  return `<a class="hero-trend" href="#analyticsSection">
    <span>Spending · Last 7 days ${uiIcon('arrow-out')}</span>
    ${max > 0 ? `<span class="spark-bars" aria-hidden="true">${days.map(({ date, total }) =>
      `<i style="--bar:${total / max * 100}%" title="${dateLabel(date)} · ${fmt(total)}"></i>`
    ).join('')}</span>` : '<span class="trend-empty">No expenses recorded this week.</span>'}
  </a>`;
}

function renderAnalytics({ total, categoryEntries, recentDays, average, peak, days, closedCycles }) {
  const lastCycle = closedCycles.at(-1);
  const recentMax = Math.max(1, ...recentDays.map((day) => day.total));
  const cycleMax = Math.max(1, ...closedCycles.map((cycle) => cycle.total));
  const shortWeekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' });
  const pace = lastCycle?.average != null && average != null ? roundMoney(average - lastCycle.average) : null;
  return `
    <div class="analytics-metrics">
      <div class="detail-tile"><div class="detail-label">Daily average · current cycle</div>
        <strong class="detail-value">${average === null ? '—' : fmt(average)}</strong>
        <div class="hint">${days ? `${days} calendar day${days === 1 ? '' : 's'}, including days without spending` : 'The cycle starts after the selected date'}</div>
      </div>
      <div class="detail-tile"><div class="detail-label">Highest spending day · current cycle</div>
        <strong class="detail-value">${peak ? fmt(peak.total) : '—'}</strong>
        <div class="hint">${peak ? dateLabel(peak.date) : 'No expenses in the current cycle yet'}</div>
      </div>
      <div class="detail-tile"><div class="detail-label">Total recorded spending</div>
        <strong class="detail-value">${fmt(total)}</strong><div class="hint">All recorded cycles</div>
      </div>
    </div>
    <div class="analytics-grid">
      <section class="analytics-block" aria-labelledby="recentTitle">
        <h3 id="recentTitle">Last 7 days</h3>
        ${recentDays.some(({ total }) => total > 0) ? `
          <ul class="day-chart" role="list" aria-label="Daily spending over the last seven days">
            ${recentDays.map(({ date, total }) => `
              <li aria-label="${dateLabel(date)}: ${fmt(total)}" title="${dateLabel(date)}: ${fmt(total)}">
                <span class="day-track" aria-hidden="true"><span style="--bar:${total / recentMax * 100}%"></span></span>
                <span aria-hidden="true">${shortWeekday.format(new Date(`${date}T00:00:00Z`))}</span>
                <strong aria-hidden="true">${fmt(total)}</strong>
              </li>
            `).join('')}
          </ul>
        ` : '<p class="empty">No expenses recorded in the last seven days.</p>'}
      </section>
      <section class="analytics-block" aria-labelledby="categoriesTitle">
        <h3 id="categoriesTitle">Spending by category</h3>
        ${categoryEntries.length ? `<ul class="analytics-list category-chart" role="list" aria-labelledby="categoriesTitle"${categoryEntries.length > 8 ? ' tabindex="0"' : ''}>${categoryEntries.map(([category, amount]) => {
          const share = total > 0 ? amount / total * 100 : 0;
          return `<li>
            <div class="chart-label"><span>${escapeHTML(category)}</span><strong>${fmt(amount)} · ${share.toFixed(1)}%</strong></div>
            <div class="chart-track" aria-hidden="true"><span style="--bar:${share}%"></span></div>
          </li>`;
        }).join('')}</ul>` : '<p class="empty">Log an expense to see where your money goes.</p>'}
      </section>
    </div>
    <section class="analytics-block cycle-trend" aria-labelledby="cycleTrendTitle">
      <h3 id="cycleTrendTitle">Spending across cycles</h3>
      ${closedCycles.length ? `
        <p class="panel-desc">Up to six completed cycles. Daily averages account for different cycle lengths.</p>
        ${pace !== null ? `<p class="comparison">Current pace: <strong>${fmt(average)}/day</strong> · Previous cycle: <strong>${fmt(lastCycle.average)}/day</strong>. ${pace ? `${fmt(Math.abs(pace))}/day ${pace > 0 ? 'higher' : 'lower'}.` : 'Same daily pace.'}</p>` : ''}
        <ol class="analytics-list" role="list">${closedCycles.map(({ date, end, days, total, average }) => `
          <li>
            <div class="chart-label"><span>${dateLabel(date)} · ${days} days</span><strong>${fmt(total)}</strong></div>
            <div class="chart-track" aria-hidden="true"><span style="--bar:${total / cycleMax * 100}%"></span></div>
            <p class="hint">Closed ${dateLabel(end)} · ${average === null ? 'Daily average unavailable' : `${fmt(average)}/day`}</p>
          </li>
        `).join('')}</ol>
      ` : '<p class="empty">Complete an allowance cycle to compare spending across cycles.</p>'}
    </section>`;
}

function bindDashboardEvents(cycle) {
  document.getElementById('expenseForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const amount = Number(document.getElementById('expenseAmount').value);
    if (!isValidMoneyAmount(amount) || amount <= 0) {
      formError('expenseFeedback', 'expenseAmount', 'Enter a positive expense within range, with up to two decimal places.');
      return;
    }
    const date = todayISO();
    if (date < cycle.receivedDate) {
      formError('expenseFeedback', 'expenseAmount', 'An expense cannot be dated before this cycle started. Check the current date.', false);
      return;
    }
    const expense = {
      id: globalThis.crypto?.randomUUID?.() ?? `expense-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      amount,
      category: document.getElementById('expenseCategory').value,
      note: document.getElementById('expenseNote').value.trim(),
      date,
      ...readAttribution('expense', workspaceOf(data)),
    };
    saveData({ ...data, currentCycle: { ...cycle, expenses: [...cycle.expenses, expense] } },
      'Expense added. Balance updated.', { focus: 'expenseAmount' });
  });

  document.getElementById('extraFundsForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const amount = Number(document.getElementById('extraFundsAmount').value);
    if (!isValidMoneyAmount(amount) || amount <= 0) {
      formError('fundFeedback', 'extraFundsAmount', 'Enter a positive Extra Funds amount within range, with up to two decimal places.');
      return;
    }
    const date = todayISO();
    if (date < cycle.receivedDate) {
      formError('fundFeedback', 'extraFundsAmount', 'Extra Funds cannot be dated before this cycle started. Check the current date.', false);
      return;
    }
    const fund = {
      id: globalThis.crypto?.randomUUID?.() ?? `fund-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      amount,
      note: document.getElementById('extraFundsNote').value.trim(),
      date,
      ...readAttribution('extra', workspaceOf(data)),
    };
    saveData({ ...data, currentCycle: { ...cycle, extraFunds: [...cycle.extraFunds, fund] } },
      'Extra funds added. Balance updated.', { focus: 'extraFundsAmount' });
  });

  document.getElementById('goalForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const target = Number(document.getElementById('goalInput').value || 0);
    if (!isValidMoneyAmount(target) || target < 0) {
      formError('goalFeedback', 'goalInput', 'Enter a valid savings goal with up to two decimal places.');
      return;
    }
    saveData({ ...data, currentCycle: { ...cycle, savingsGoal: target } }, 'Savings goal updated.', { focus: 'goalInput' });
  });

  document.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', () => {
    const expense = cycle.expenses.find((item) => item.id === button.dataset.delete);
    if (!expense || !window.confirm(`Delete this ${fmt(expense.amount)} expense from ${dateLabel(expense.date)}? Your available balance will increase by that amount.`)) return;
    const expenses = cycle.expenses.filter((item) => item.id !== expense.id);
    saveData({ ...data, currentCycle: { ...cycle, expenses } }, 'Expense deleted.', { focus: 'expenseSection' });
  }));

  document.querySelectorAll('[data-delete-fund]').forEach((button) => button.addEventListener('click', () => {
    const fund = cycle.extraFunds.find((item) => item.id === button.dataset.deleteFund);
    if (!fund || !window.confirm(`Delete this ${fmt(fund.amount)} Extra Funds entry from ${dateLabel(fund.date)}? Your available balance will decrease by that amount.`)) return;
    const extraFunds = cycle.extraFunds.filter((item) => item.id !== fund.id);
    saveData({ ...data, currentCycle: { ...cycle, extraFunds } }, 'Extra funds deleted. Balance updated.', { focus: 'extraFundsSection' });
  }));

  document.getElementById('rolloverOpen').addEventListener('click', () => {
    const panel = document.getElementById('rolloverPanel');
    panel.classList.remove('hidden');
    document.getElementById('rolloverOpen').ariaExpanded = 'true';
    document.getElementById('nextAllowance').focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'nearest' });
  });

  bindRolloverPreview(cycle);
}

function bindRolloverPreview(cycle) {
  const amountElement = document.getElementById('nextAllowance');
  const preview = document.getElementById('rolloverPreview');
  const update = () => {
    const allowance = Number(amountElement.value);
    const closing = remainingBalance(cycle);
    const percent = savingsPercent();
    const calculation = isValidMoneyAmount(allowance) && allowance > 0 ? calculateNewCycle(allowance, closing, percent) : null;
    if (!calculation) {
      preview.innerHTML = '<div class="rollover-line"><span>Enter the new allowance to preview your starting balance.</span></div>';
      return;
    }
    preview.innerHTML = `
      <div class="rollover-line"><span>New allowance</span><strong>${fmt(allowance)}</strong></div>
      <div class="rollover-line"><span>Reserved savings (${percent}%)</span><strong>${fmt(calculation.transfer)}</strong></div>
      <div class="rollover-line"><span>Spendable portion of new allowance</span><strong>${fmt(calculation.spendableBase)}</strong></div>
      <div class="rollover-line"><span>Previous ${closing >= 0 ? 'surplus' : 'deficit'}</span><strong class="${closing < 0 ? 'balance-negative' : 'balance-positive'}">${closing > 0 ? '+' : ''}${fmt(closing)}</strong></div>
      <div class="rollover-line rollover-total"><span>New starting spendable balance</span><strong class="${calculation.startingBalance < 0 ? 'balance-negative' : 'balance-positive'}">${fmt(calculation.startingBalance)}</strong></div>`;
  };
  amountElement.addEventListener('input', update);
  update();

  document.getElementById('cancelRollover').addEventListener('click', () => {
    document.getElementById('rolloverPanel').classList.add('hidden');
    const opener = document.getElementById('rolloverOpen');
    opener.ariaExpanded = 'false';
    opener.focus();
  });

  document.getElementById('rolloverForm').addEventListener('submit', (event) => {
    event.preventDefault();
    if (data.currentCycle !== cycle || data.history.some((item) => item.id === cycle.id)) {
      notify('This cycle is no longer current. Review the current cycle before closing it.');
      return;
    }
    const allowance = Number(amountElement.value);
    const date = document.getElementById('nextDate').value;
    if (!isValidMoneyAmount(allowance) || allowance <= 0) {
      formError('rolloverFeedback', 'nextAllowance', 'Enter a positive allowance within range, with up to two decimal places.');
      return;
    }
    if (!isISODate(date) || date <= cycle.receivedDate || date > todayISO()) {
      formError('rolloverFeedback', 'nextDate', 'Choose a received date after this cycle started and on or before today.');
      return;
    }
    const conflict = [...cycle.expenses, ...cycle.extraFunds].find((entry) => entry.date >= date);
    if (conflict) {
      formError('rolloverFeedback', 'nextDate', `Cannot close this cycle on ${dateLabel(date)}. It has an expense or Extra Funds entry dated ${dateLabel(conflict.date)}. Choose a date after all entries in the cycle.`);
      return;
    }
    const closing = remainingBalance(cycle);
    const closed = {
      id: cycle.id,
      receivedDate: cycle.receivedDate,
      closedDate: date,
      cycleLength: elapsedDays(cycle.receivedDate, date),
      allowance: cycle.allowance,
      totalSpent: spentTotal(cycle),
      closingBalance: closing,
      transfer: cycle.transfer,
      expenses: cycle.expenses,
      extraFunds: cycle.extraFunds,
      savingsGoal: cycle.savingsGoal,
      ...recordLabels(cycle),
    };
    const nextData = {
      ...data,
      history: [...data.history, closed],
      currentCycle: { ...makeCycle(allowance, date, closing, savingsPercent()),
        ...readAttribution('rollover', workspaceOf(data)) },
    };
    if (saveData(nextData, 'New cycle started. Previous balance carried forward.', { focus: 'dashboardHome' })) {
      window.scrollTo({ top: 0 });
    }
  });
}

const sidebarToggle = document.getElementById('collapseSidebar');
sidebarToggle?.addEventListener('click', () => {
  const collapsed = sidebarToggle.ariaExpanded !== 'false';
  sidebarToggle.ariaExpanded = String(!collapsed);
  sidebarToggle.ariaLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
});

function navigateWorkspace(event) {
  const link = event.target.closest('.workspace-link');
  if (!link) return;
  event.preventDefault();
  const { navTarget } = link.dataset;
  const target = document.getElementById(navTarget);
  if (!target) {
    notify('Start an allowance cycle to open this section.');
    return;
  }
  document.querySelectorAll('.workspace-link[data-nav-target]').forEach((item) => {
    const active = item.dataset.navTarget === navTarget && !item.classList.contains('brand');
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'location');
    else item.removeAttribute('aria-current');
  });
  if (navTarget === 'topbar') document.getElementById('workspaceTools').open = true;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
}

for (const id of ['mobileNav', 'desktopSidebar', 'topbar']) {
  document.getElementById(id)?.addEventListener('click', navigateWorkspace);
}

const workspaceUI = installWorkspaceUI({
  state: () => ({ data, key: storage.key, message: storage.message }),
  save: saveData, backup: exportBackup, today: todayISO, money: fmt, date: dateLabel,
});
window.addEventListener('pageshow', refreshGreeting);
window.addEventListener('focus', refreshGreeting);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshGreeting();
});
render();
if (storage.message) notify(storage.message);
