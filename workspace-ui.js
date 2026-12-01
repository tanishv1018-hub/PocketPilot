import { remainingBalance, roundMoney } from './finance.js';
import { excelReportData } from './excel-report.js';
import {
  attributionFields, attributionChoices, bookTransactions, clearBook, expenseCategories,
  labelCollections, startBook, uuid, workspaceOf,
} from './ledger-model.js';

export const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));

const labels = { member: 'Family member', paymentMethod: 'Payment method' };
const option = (value, name, selected) =>
  `<option value="${escapeHTML(value)}"${value === selected ? ' selected' : ''}>${escapeHTML(name)}</option>`;

export function categoryOptions(selected) {
  const categories = selected && !expenseCategories.includes(selected)
    ? [...expenseCategories.slice(0, -1), selected, 'Other'] : expenseCategories;
  return categories.map((category) => option(category, category, selected)).join('');
}

export function attributionInputs(prefix, workspace, record = {}) {
  return attributionFields.filter((key) => key !== 'member' || workspace.mode === 'family').map((key) => {
    const saved = record[key];
    const choices = workspace[labelCollections[key]].filter(({ archived, id }) => !archived && id !== saved?.id);
    return `<div class="field"><label for="${prefix}-${key}">${labels[key]}</label>
      <select id="${prefix}-${key}">${option('', 'Not Specified', '')}
      ${saved ? option(saved.id, saved.name, saved.id) : ''}
      ${choices.map(({ id, name }) => option(id, name)).join('')}</select></div>`;
  }).join('');
}

export function readAttribution(prefix, workspace, record = {}) {
  const result = {};
  for (const key of attributionFields) {
    if (key === 'member' && workspace.mode !== 'family') {
      if (record[key]) result[key] = record[key];
      continue;
    }
    const selected = document.getElementById(`${prefix}-${key}`)?.value;
    const chosen = record[key]?.id === selected ? record[key] :
      workspace[labelCollections[key]].find(({ id, archived }) => id === selected && !archived);
    if (chosen) result[key] = { id: chosen.id, name: chosen.name };
  }
  return result;
}

export const attributionText = (record) => attributionFields.map((key) => record[key]?.name).filter(Boolean).join(' · ');

export function installWorkspaceUI({ state, save, backup, today, money, date }) {
  const byId = (id) => document.getElementById(id);
  const names = ['books', 'labels', 'records', 'editExpense'];
  const dialogs = Object.fromEntries(names.map((name) => [name, byId(`${name}Dialog`)]));
  const tools = byId('workspaceTools');
  let context;
  let selectedBook;
  let filters = {};
  let edit;
  const current = () => state().data;
  const workspace = () => workspaceOf(current());
  const selected = () => selectedBook === workspace().bookId ? current() :
    workspace().archives.find(({ id }) => id === selectedBook);
  const activeSelection = () => selectedBook === workspace().bookId;

  function open(name) {
    context = state().key;
    tools.open = false;
    dialogs[name].showModal();
  }
  function failure(name, run) {
    const feedback = byId(`${name}Feedback`);
    feedback.textContent = '';
    try {
      if (context !== state().key) throw Error('The workspace changed. Reopen this dialog.');
      run();
    } catch (error) { feedback.textContent = error.message; }
  }
  function persist(ledger, message) {
    if (!save(ledger, message)) throw Error(state().message || 'Changes could not be saved.');
  }
  function renderBooks() {
    const { bookId, archives } = workspace();
    byId('bookSelection').innerHTML = option(bookId, 'Current book', selectedBook) +
      [...archives].reverse().map(({ id, date: day }) => option(id, `Archived ${date(day)} · ${id.slice(0, 6)}`, selectedBook)).join('');
  }
  function renderLabels() {
    const { mode, members, paymentMethods } = workspace();
    byId('workspaceMode').value = mode;
    byId('membersSection').hidden = mode !== 'family';
    for (const [field, list] of [['member', members], ['paymentMethod', paymentMethods]]) {
      byId(`${field}Labels`).innerHTML = list.length ? list.map(({ id, name, archived }) =>
        `<li><span>${escapeHTML(name)}${archived ? ' · Archived' : ''}</span>
         ${archived ? '' : `<button type="button" class="secondary-btn" data-label-action="rename" data-field="${field}" data-id="${escapeHTML(id)}">Rename</button>
         <button type="button" class="secondary-btn" data-label-action="archive" data-field="${field}" data-id="${escapeHTML(id)}">Archive</button>`}</li>`).join('') :
        '<li class="hint">No labels added.</li>';
    }
  }
  function renderRecords(resetControls = false) {
    const book = selected();
    if (!book) { dialogs.records.close(); return; }
    if (resetControls) {
      for (const field of attributionFields) {
        const input = byId(`filter-${field}`);
        input.innerHTML = option('', `All ${labels[field].toLowerCase()}s`) + option('unassigned', 'Not Specified') +
          attributionChoices(current(), book, field).map(({ id, name, archived }) =>
            option(id, archived ? `${name} (archived)` : name, filters[field])).join('');
      }
      byId('filter-category').innerHTML = option('', 'All categories') + categoryOptions(filters.category);
      for (const field of [...attributionFields, 'category']) byId(`filter-${field}`).value = filters[field] ?? '';
    }
    const rows = bookTransactions(book, filters);
    const totals = { Allowance: 0, Expense: 0, 'Extra Funds': 0 };
    for (const { kind, amount } of rows) totals[kind] += amount;
    byId('recordsTitle').textContent = activeSelection() ? 'Current book records' : `Book archived ${date(book.date)}`;
    byId('recordsSummary').textContent =
      `Allowances ${money(roundMoney(totals.Allowance))} · Expenses ${money(roundMoney(totals.Expense))} · Extra Funds ${money(roundMoney(totals['Extra Funds']))}` +
      (activeSelection() ? '' : ` · Recorded balance ${money(book.currentCycle ? remainingBalance(book.currentCycle) : (book.history.at(-1)?.closingBalance ?? 0))}`);
    const report = excelReportData(book, { scope: 'all', today: book.date ?? today(), filters });
    byId('recordCategories').innerHTML = report.analytics.map(([category, count, amount]) =>
      `<li><span>${escapeHTML(category)} · ${count}</span><strong>${money(amount)}</strong></li>`).join('') ||
      '<li class="hint">No matching expenses.</li>';
    byId('recordWeeks').innerHTML = report.weekly.filter(([, , , , amount]) => amount > 0)
      .map(([, week, start, end, amount]) => `<li><span>${week} · ${date(start.toISOString().slice(0, 10))}${end ? ' – ' + date(end.toISOString().slice(0, 10)) : ''}</span><strong>${money(amount)}</strong></li>`).join('') ||
      '<li class="hint">No matching weekly spending.</li>';
    byId('recordRows').innerHTML = rows.length ? rows.map(({ kind, record, date: day, amount, cycle }) =>
      `<li><div><strong>${kind}${kind === 'Expense' ? ' · ' + escapeHTML(record.category) : ''}</strong>
        <div class="hint">${date(day)} · ${escapeHTML(record.member?.name ?? 'Not Specified')} · ${escapeHTML(record.paymentMethod?.name ?? 'Not Specified')}</div>
        ${record.note ? `<div>${escapeHTML(record.note)}</div>` : ''}</div><strong>${money(amount)}</strong>
        ${activeSelection() && kind === 'Expense' ? `<button type="button" class="secondary-btn" data-edit="${escapeHTML(record.id)}" data-cycle="${escapeHTML(cycle.id)}">Edit</button>` : ''}</li>`).join('') :
      '<li class="empty">No records match this selection.</li>';
  }
  function findExpense(cycleId, expenseId) {
    for (const cycle of [current().currentCycle, ...current().history]) {
      if (cycle?.id === cycleId) return { cycle, expense: cycle.expenses.find(({ id }) => id === expenseId) };
    }
    return {};
  }

  for (const name of names) byId(`${name}Close`).addEventListener('click', () => dialogs[name].close());
  tools.addEventListener('toggle', () => {
    if (tools.open) tools.querySelector('.tool-body').scrollTop = 0;
  });
  byId('booksOpen').addEventListener('click', () => {
    selectedBook = workspace().bookId;
    byId('booksFeedback').textContent = '';
    renderBooks();
    open('books');
  });
  byId('bookSelection').addEventListener('change', (event) => { selectedBook = event.target.value; });
  byId('bookBackup').addEventListener('click', () => failure('books', () => backup()));
  byId('startBook').addEventListener('click', () => failure('books', () => {
    if (!window.confirm('Archive the current book and start a new book with zero balances? Your workspace preferences and labels will be kept.')) return;
    persist(startBook(current(), today()), 'New book started. The previous book is archived.');
    dialogs.books.close();
  }));
  byId('clearBook').addEventListener('click', () => failure('books', () => {
    const scope = activeSelection() ? 'the current book' : 'the selected archived book';
    if (!window.confirm(`Permanently clear all financial data in ${scope}? This removes allowances, expenses, Extra Funds, reserves and goals. Other books, your account and preferences are kept. For accounts, the clear is applied to the cloud when sync completes.`)) return;
    persist(clearBook(current(), selectedBook), 'Book cleared on this device. Check sync status for the cloud copy.');
    selectedBook = workspace().bookId;
    renderBooks();
  }));
  function showRecords(bookId) {
    selectedBook = bookId;
    filters = {};
    byId('recordsFeedback').textContent = '';
    renderRecords(true);
    open('records');
  }
  byId('viewBook').addEventListener('click', () => failure('books', () => {
    if (!selected()) throw Error('This book is no longer available.');
    dialogs.books.close();
    showRecords(selectedBook);
  }));
  byId('recordsOpen').addEventListener('click', () => showRecords(workspace().bookId));
  byId('recordFilters').addEventListener('change', () => {
    filters = Object.fromEntries([...attributionFields, 'category'].map((key) => [key, byId(`filter-${key}`).value]));
    renderRecords();
  });
  byId('recordExcel').addEventListener('click', () => failure('records', () => {
    const filterLabel = Object.entries(filters).filter(([, value]) => value).map(([key]) =>
      `${labels[key] ?? 'Category'}: ${byId(`filter-${key}`).selectedOptions[0].textContent}`).join(' · ');
    dialogs.records.close();
    document.dispatchEvent(new CustomEvent('pocketpilot:export', { detail: { bookId: selectedBook, filters, filterLabel } }));
  }));
  byId('recordBackup').addEventListener('click', () => failure('records', () => backup(selectedBook)));
  byId('recordRows').addEventListener('click', (event) => failure('records', () => {
    const button = event.target.closest('[data-edit]');
    if (!button || !activeSelection()) return;
    const { cycle, expense } = findExpense(button.dataset.cycle, button.dataset.edit);
    if (!expense) return;
    edit = { bookId: selectedBook, cycleId: cycle.id, expense };
    byId('editCategory').innerHTML = categoryOptions(expense.category);
    byId('editNote').value = expense.note;
    byId('editAttribution').innerHTML = attributionInputs('edit', workspace(), expense);
    byId('editExpenseFeedback').textContent = '';
    open('editExpense');
  }));
  byId('editExpenseForm').addEventListener('submit', (event) => {
    event.preventDefault();
    failure('editExpense', () => {
      const { cycle, expense } = findExpense(edit.cycleId, edit.expense.id);
      if (workspace().bookId !== edit.bookId || expense !== edit.expense) throw Error('This expense changed. Reopen it before saving.');
      const { member, paymentMethod, ...base } = expense;
      const category = byId('editCategory').value;
      if (!expenseCategories.includes(category) && category !== expense.category) throw Error('Select a valid category.');
      const changed = { ...base, category, note: byId('editNote').value.trim(),
        ...readAttribution('edit', workspace(), expense) };
      const revised = { ...cycle, expenses: cycle.expenses.map((entry) => entry === expense ? changed : entry) };
      persist(cycle === current().currentCycle ? { ...current(), currentCycle: revised } :
        { ...current(), history: current().history.map((entry) => entry === cycle ? revised : entry) }, 'Expense details updated.');
      dialogs.editExpense.close();
      renderRecords(true);
    });
  });

  byId('labelsOpen').addEventListener('click', () => {
    byId('labelsFeedback').textContent = '';
    renderLabels();
    open('labels');
  });
  byId('workspaceMode').addEventListener('change', (event) => failure('labels', () => {
    persist({ ...current(), workspace: { ...workspace(), mode: event.target.value } }, 'Workspace mode saved.');
    renderLabels();
  }));
  function updateLabel(field, action, id) {
    const key = labelCollections[field];
    if (!key || (field === 'member' && workspace().mode !== 'family')) return;
    const list = workspace()[key];
    const label = list.find((item) => item.id === id && !item.archived);
    if (action !== 'add' && !label) return;
    let next;
    if (action === 'archive') {
      if (!window.confirm(`Archive ${label.name}? Past transactions will keep their recorded attribution.`)) return;
      next = list.map((item) => item === label ? { ...item, archived: true } : item);
    } else {
      const value = window.prompt(`${action === 'add' ? 'Add' : 'Rename'} ${labels[field].toLowerCase()}`, label?.name ?? '');
      if (value === null) return;
      const name = value.trim();
      if (!name || name.length > 60) throw Error('Enter a label between 1 and 60 characters.');
      if (list.some((item) => !item.archived && item !== label && item.name.toLowerCase() === name.toLowerCase())) {
        throw Error('An active label with this name already exists.');
      }
      next = label ? list.map((item) => item === label ? { ...item, name } : item) :
        [...list, { id: uuid(), name, archived: false }];
    }
    persist({ ...current(), workspace: { ...workspace(), [key]: next } }, 'Attribution settings saved.');
    renderLabels();
  }
  dialogs.labels.addEventListener('click', (event) => failure('labels', () => {
    const button = event.target.closest('[data-label-action]');
    if (button) updateLabel(button.dataset.field, button.dataset.labelAction, button.dataset.id);
  }));

  return {
    refresh() {
      if (context !== state().key) {
        for (const dialog of Object.values(dialogs)) if (dialog.open) dialog.close();
        byId('recordRows').textContent = '';
        byId('recordCategories').textContent = '';
        byId('recordWeeks').textContent = '';
        byId('memberLabels').textContent = '';
        byId('paymentMethodLabels').textContent = '';
        byId('editNote').value = '';
        byId('editAttribution').textContent = '';
        edit = undefined;
      } else {
        if (dialogs.books.open) renderBooks();
        if (dialogs.records.open) renderRecords(true);
        if (dialogs.labels.open) renderLabels();
      }
    },
  };
}
