export const expenseCategories = Object.freeze([
  'Transport', 'Food', 'Entertainment', 'Shopping', 'Education', 'Groceries', 'Healthcare',
  'Rent & Housing', 'Bills & Utilities', 'Subscriptions', 'Travel', 'Fitness & Sports',
  'Personal Care', 'Gifts & Donations', 'Repairs & Maintenance', 'Other',
]);

export const expenseCategory = (category) => category === 'Metro' ? 'Transport' : category;
export function compareExpenseCategories(left, right) {
  const rank = (category) => {
    const index = expenseCategories.indexOf(category);
    return index < 0 ? expenseCategories.length - 1.5 : index;
  };
  return rank(left) - rank(right) || left.localeCompare(right);
}
export const defaultBookId = 'legacy';
export const attributionFields = ['member', 'paymentMethod'];
export const labelCollections = { member: 'members', paymentMethod: 'paymentMethods' };
const emptyBook = () => ({ currentCycle: null, history: [] });
export const workspaceOf = (ledger) => ledger.workspace ?? {
  bookId: defaultBookId, archives: [], deletedBookIds: [], mode: 'individual', members: [], paymentMethods: [],
};
export const cyclesOf = (book) => [...book.history, ...(book.currentCycle ? [book.currentCycle] : [])];
const bookRecords = ({ currentCycle, history }) => ({ currentCycle, history });
export const uuid = () => globalThis.crypto.randomUUID();

export function startBook(ledger, today, id = uuid()) {
  const workspace = workspaceOf(ledger);
  const archive = { id: workspace.bookId, date: today, ...bookRecords(ledger) };
  return { ...ledger, ...emptyBook(), workspace: {
    ...workspace, bookId: id, archives: [...workspace.archives, archive],
  } };
}

export function clearBook(ledger, id, newId = uuid()) {
  const workspace = workspaceOf(ledger);
  const active = workspace.bookId === id;
  if (!active && !workspace.archives.some((book) => book.id === id)) throw Error('This book is no longer available.');
  return { ...ledger, ...(active ? emptyBook() : {}), workspace: {
    ...workspace, bookId: active ? newId : workspace.bookId,
    archives: workspace.archives.filter((book) => book.id !== id),
    deletedBookIds: [...workspace.deletedBookIds, id],
  } };
}

export function restoreLedger(current, backup, today) {
  if (!backup.workspace) {
    return current.workspace ? { ...backup, workspace: current.workspace } : backup;
  }
  const existing = workspaceOf(current);
  const incoming = backup.workspace;
  const protectedIds = new Set([existing.bookId, ...existing.archives.map((book) => book.id)]);
  const deletedBookIds = [...new Set([...existing.deletedBookIds,
    ...incoming.deletedBookIds.filter((id) => !protectedIds.has(id))])];
  if (existing.deletedBookIds.includes(incoming.bookId)) {
    throw Error('This backup’s active book was permanently cleared in this workspace.');
  }
  const archives = new Map(existing.archives.map((book) => [book.id, book]));
  for (const book of incoming.archives) {
    if (!deletedBookIds.includes(book.id) && !archives.has(book.id)) archives.set(book.id, book);
  }
  const bookId = archives.has(incoming.bookId) ? uuid() : incoming.bookId;
  if (existing.bookId !== bookId && (current.workspace || current.currentCycle || current.history.length)) {
    archives.set(existing.bookId, { id: existing.bookId, date: today, ...bookRecords(current) });
  }
  archives.delete(bookId);
  return { ...backup, workspace: { ...incoming, bookId, archives: [...archives.values()], deletedBookIds } };
}

// A cloud replacement may discard ordinary local edits, but never discard an unacknowledged clear.
export function keepPendingClears(local, cloud) {
  if (!local?.workspace?.deletedBookIds.length) return cloud;
  let result = cloud;
  for (const id of local.workspace.deletedBookIds) {
    const workspace = workspaceOf(result);
    if (workspace.deletedBookIds.includes(id)) continue;
    if (workspace.bookId === id || workspace.archives.some((book) => book.id === id)) {
      result = clearBook(result, id);
    } else {
      result = { ...result, workspace: { ...workspace, deletedBookIds: [...workspace.deletedBookIds, id] } };
    }
  }
  return result;
}

export function hasMetro(ledger) {
  return [ledger, ...(ledger.workspace?.archives ?? [])].some((book) =>
    cyclesOf(book).some((cycle) => cycle.expenses?.some(({ category }) => category === 'Metro')));
}

export const recordLabels = (record) => Object.fromEntries(attributionFields
  .filter((key) => record[key]).map((key) => [key, record[key]]));

export function attributionChoices(ledger, book, field) {
  const choices = new Map(workspaceOf(ledger)[labelCollections[field]].map((label) => [label.id, label]));
  for (const cycle of cyclesOf(book)) {
    for (const record of [cycle, ...cycle.expenses, ...(cycle.extraFunds ?? [])]) {
      const label = record[field];
      if (label && !choices.has(label.id)) choices.set(label.id, label);
    }
  }
  return [...choices.values()];
}

export function recordMatches(record, { member, paymentMethod, category } = {}, isExpense = false) {
  if (category && (!isExpense || expenseCategory(record.category) !== category)) return false;
  return attributionFields.every((key) => {
    const selected = key === 'member' ? member : paymentMethod;
    return !selected || (selected === 'unassigned' ? !record[key] : record[key]?.id === selected);
  });
}

export function bookTransactions(book, filters = {}) {
  return cyclesOf(book).flatMap((cycle) => [
    { kind: 'Allowance', record: cycle, date: cycle.receivedDate, amount: cycle.allowance, cycle },
    ...cycle.expenses.map((record) => ({ kind: 'Expense', record, date: record.date, amount: record.amount, cycle })),
    ...(cycle.extraFunds ?? []).map((record) => ({ kind: 'Extra Funds', record, date: record.date, amount: record.amount, cycle })),
  ]).filter(({ kind, record }) => recordMatches(record, filters, kind === 'Expense'))
    .sort((a, b) => b.date.localeCompare(a.date));
}
