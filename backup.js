import { elapsedDays, hasValidCycleTotals, isSavingsPercent, isValidMoneyAmount, roundMoney, spentTotal } from './finance.js';
import { normaliseAppearance } from './appearance.js';
import { attributionFields, expenseCategory } from './ledger-model.js';

export function isISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isID(value) {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim();
}

function normaliseLabel(value, description) {
  if (!isRecord(value) || !isID(value.id) || value.id.length > 100 || value.id === 'unassigned' ||
      typeof value.name !== 'string' || !value.name.trim() || value.name !== value.name.trim() || value.name.length > 60) {
    throw new Error(`${description} has an invalid attribution label.`);
  }
  return { id: value.id, name: value.name };
}

function normaliseAttribution(record, description) {
  return Object.fromEntries(attributionFields.filter((field) => record[field] !== undefined)
    .map((field) => [field, normaliseLabel(record[field], description)]));
}

function normaliseLabels(records, description) {
  if (!Array.isArray(records)) throw new Error(`${description} must be a list.`);
  const ids = new Set();
  return records.map((record) => {
    const label = normaliseLabel(record, description);
    if (typeof record.archived !== 'boolean' || ids.has(label.id)) throw new Error(`${description} contains an invalid or repeated label.`);
    ids.add(label.id);
    return { ...label, archived: record.archived };
  });
}

function money(value) {
  if (typeof value !== 'number' &&
      !(typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim()))) return NaN;
  const rounded = roundMoney(value);
  return Number.isFinite(Number(value)) && isValidMoneyAmount(rounded) ? rounded : NaN;
}

function normaliseTransactions(records, label, isExpense) {
  if (!Array.isArray(records)) throw new Error(`${label} must be a list.`);
  const ids = new Set();
  return records.map((record, index) => {
    const amount = money(record?.amount);
    const note = isExpense ? (record?.note ?? '') : record?.note;
    if (!isRecord(record) || !isID(record.id) || ids.has(record.id) ||
        !(amount > 0) || !isISODate(record.date) || typeof note !== 'string' ||
        note.length > 70 || (isExpense &&
          (typeof record.category !== 'string' || record.category.length > 40))) {
      throw new Error(`${label} entry ${index + 1} has an invalid or repeated ID, amount, date, note${isExpense ? ', or category' : ''}.`);
    }
    ids.add(record.id);
    return { ...record, amount, note, ...(isExpense ? { category: expenseCategory(record.category) } : {}),
      ...normaliseAttribution(record, label) };
  });
}

function normaliseCycle(cycle, label, closed) {
  if (!isRecord(cycle) || !isID(cycle.id) || !isISODate(cycle.receivedDate)) {
    throw new Error(`${label} has an invalid ID or received date.`);
  }

  const allowance = money(cycle.allowance);
  const transfer = money(cycle.transfer);
  if (!(allowance > 0) || !(transfer >= 0 && transfer <= allowance)) {
    throw new Error(`${label} has an invalid allowance or transfer amount.`);
  }

  const expenses = normaliseTransactions(
    closed && cycle.expenses === undefined ? [] : cycle.expenses,
    `${label} expenses`, true
  );
  const extraFunds = normaliseTransactions(
    cycle.extraFunds === undefined ? [] : cycle.extraFunds,
    `${label} Extra Funds`, false
  );
  const savingsGoal = money(cycle.savingsGoal === undefined ? 0 : cycle.savingsGoal);
  if (!(savingsGoal >= 0)) throw new Error(`${label} has an invalid savings goal.`);
  const normalised = { id: cycle.id, receivedDate: cycle.receivedDate, allowance, transfer, expenses,
    ...normaliseAttribution(cycle, label) };
  if (closed) {
    const { cycleLength, closedDate } = cycle;
    if (!isISODate(closedDate) || closedDate < cycle.receivedDate ||
        !Number.isSafeInteger(cycleLength) || cycleLength < 0) {
      throw new Error(`${label} has an invalid closing date or cycle length.`);
    }
    const totalSpent = money(cycle.totalSpent);
    const closingBalance = money(cycle.closingBalance);
    if (!(totalSpent >= 0) || !Number.isFinite(closingBalance) ||
        !isValidMoneyAmount(spentTotal({ expenses }))) {
      throw new Error(`${label} has an invalid spending total or closing balance.`);
    }
    return {
      ...normalised, closedDate, cycleLength: elapsedDays(cycle.receivedDate, closedDate), totalSpent, closingBalance,
      ...(cycle.extraFunds === undefined ? {} : { extraFunds }),
      ...(cycle.savingsGoal === undefined ? {} : { savingsGoal }),
    };
  }

  const spendableBase = money(cycle.spendableBase);
  const carryover = money(cycle.carryover === undefined ? 0 : cycle.carryover);
  if (!(spendableBase >= 0) || !Number.isFinite(carryover)) {
    throw new Error(`${label} has an invalid spendable balance or carryover.`);
  }
  const current = { ...normalised, spendableBase, carryover, savingsGoal, extraFunds };
  if (!hasValidCycleTotals(current)) throw new Error(`${label} totals exceed the supported amount range.`);
  return current;
}

function normaliseBook(candidate) {
  if (!isRecord(candidate) || !Array.isArray(candidate.history)) {
    throw new Error('This file is not a valid PocketPilot backup.');
  }
  const currentCycle = candidate.currentCycle == null ? null :
    normaliseCycle(candidate.currentCycle, 'The current cycle', false);
  const cycleIDs = new Set(currentCycle ? [currentCycle.id] : []);
  const history = candidate.history.map((entry, index) => {
    const label = `History cycle ${index + 1}`;
    const cycle = normaliseCycle(entry, label, true);
    if (cycleIDs.has(cycle.id)) throw new Error(`${label} repeats a cycle ID. The backup was rejected.`);
    cycleIDs.add(cycle.id);
    return cycle;
  });
  return { currentCycle, history };
}

function normaliseWorkspace(value) {
  if (!isRecord(value) || !isID(value.bookId) || !Array.isArray(value.archives) ||
      !Array.isArray(value.deletedBookIds) || !['individual', 'family'].includes(value.mode)) {
    throw new Error('Book settings are invalid.');
  }
  const ids = new Set([value.bookId]);
  const addBookId = (id) => {
    if (!isID(id) || id.length > 100 || ids.has(id)) throw new Error('Book IDs are invalid, repeated, or already cleared.');
    ids.add(id);
    return id;
  };
  const deletedBookIds = value.deletedBookIds.map(addBookId);
  const archives = value.archives.map((book) => {
    if (!isRecord(book) || !isISODate(book.date)) throw new Error('An archived book has an invalid date.');
    return { id: addBookId(book.id), date: book.date, ...normaliseBook(book) };
  });
  return {
    bookId: value.bookId, archives, deletedBookIds, mode: value.mode,
    members: normaliseLabels(value.members, 'Family members'),
    paymentMethods: normaliseLabels(value.paymentMethods, 'Payment methods'),
  };
}

export function normaliseData(candidate) {
  const book = normaliseBook(candidate);
  const savings = candidate.automaticSavings;
  if (savings !== undefined && (!isRecord(savings) ||
      typeof savings.enabled !== 'boolean' || !isSavingsPercent(savings.percent))) {
    throw new Error('Automatic Savings must have an enabled setting and a percentage from 0 to 100.');
  }
  return {
    ...book, theme: candidate.theme === 'light' ? 'light' : 'dark',
    ...(candidate.appearance === undefined ? {} : { appearance: normaliseAppearance(candidate.appearance) }),
    // Preserve absence for older snapshots, including pending cloud operations that may be retried.
    ...(savings === undefined ? {} : { automaticSavings: { enabled: savings.enabled, percent: savings.percent } }),
    ...(candidate.workspace === undefined ? {} : { workspace: normaliseWorkspace(candidate.workspace) }),
  };
}
