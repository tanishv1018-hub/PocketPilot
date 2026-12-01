import { isISODate } from './backup.js';
import { elapsedDays, remainingBalance, roundMoney } from './finance.js';
import { weeklyReport } from './reports.js';
import { compareExpenseCategories, expenseCategory, recordMatches } from './ledger-model.js';

const currency = '"₹"#,##0.00;("₹"#,##0.00);"₹"0.00';
const dateFormat = 'dd mmm yyyy';
const date = (value) => value ? new Date(`${value}T00:00:00Z`) : null;
const sum = (rows, amount) => roundMoney(rows.reduce((total, row) => total + (amount(row) ?? 0), 0));
const attribution = (entry) => [entry.member?.name ?? 'Not Specified', entry.paymentMethod?.name ?? 'Not Specified'];
const attributionColumns = [['Family member', 24], ['Payment method', 24]];

export function excelReportData(ledger, { scope, start, end, today, filters = {} }) {
  if (!['all', 'current', 'range'].includes(scope) || !isISODate(today)) throw new Error('Choose a valid reporting period.');
  if (scope === 'range' && (!isISODate(start) || !isISODate(end) || start > end)) {
    throw new Error('Enter a valid start and end date. The end must be on or after the start.');
  }
  if (scope === 'current' && !ledger.currentCycle) throw new Error('Start an allowance cycle before exporting the current cycle.');

  const inPeriod = (day) => scope !== 'range' || (day >= start && day <= end);
  const filtered = Object.values(filters).some(Boolean);
  const current = ledger.currentCycle;
  const cycles = [...(scope === 'current' ? [] : ledger.history), ...(current ? [current] : [])]
    .slice().sort((a, b) => a.receivedDate.localeCompare(b.receivedDate));
  const expenses = [];
  const funds = [];
  const cycleRows = [];
  const weekly = [];
  const savings = [];
  const categories = new Map();

  for (const cycle of cycles) {
    const active = cycle === current;
    const cycleExpenses = (cycle.expenses ?? []).filter((entry) => inPeriod(entry.date) && recordMatches(entry, filters, true));
    const cycleFunds = (cycle.extraFunds ?? []).filter((entry) => inPeriod(entry.date) && recordMatches(entry, filters));
    const entries = [...cycleExpenses, ...cycleFunds];
    const through = entries.reduce((latest, entry) => entry.date > latest ? entry.date : latest, today);
    if (scope === 'range' && !entries.length && !inPeriod(cycle.closedDate) &&
        (cycle.receivedDate > end || (cycle.closedDate ?? today) < start)) continue;

    const received = inPeriod(cycle.receivedDate) && recordMatches(cycle, filters);
    if (filtered && !received && !entries.length) continue;
    const allowance = received ? cycle.allowance : null;
    const transfer = received ? cycle.transfer : null;
    const documentedSpend = sum(cycleExpenses, (entry) => entry.amount);
    const goal = !filtered && scope !== 'range' && cycle.savingsGoal > 0 ? cycle.savingsGoal : null;
    const closing = filtered ? null : active ? (scope !== 'range' ? remainingBalance(cycle) : null) :
      (inPeriod(cycle.closedDate) ? cycle.closingBalance : null);
    const archivedSpend = !filtered && !active && scope !== 'range' ? cycle.totalSpent : null;
    const fundTotal = Array.isArray(cycle.extraFunds) ? sum(cycleFunds, (entry) => entry.amount) : null;
    const source = active ? 'Current' : 'Closed';
    cycleRows.push([date(cycle.receivedDate), date(cycle.closedDate), source,
      active ? elapsedDays(cycle.receivedDate, today) : cycle.cycleLength,
      allowance, transfer, documentedSpend, archivedSpend, closing, ...(received ? attribution(cycle) : [null, null])]);
    savings.push([date(cycle.receivedDate), source, transfer, goal, fundTotal,
      cycle.savingsGoal === undefined ? 'Historical savings goal unavailable.' :
        filtered ? 'Book-level goal omitted from the filtered report.' :
        scope === 'range' ? 'Goal snapshots are outside date-based reporting.' :
        goal === null ? 'No savings goal set.' : active ? 'Current goal snapshot.' : 'Goal at cycle close.']);

    for (const entry of cycleExpenses) {
      const category = expenseCategory(entry.category) || 'Other';
      expenses.push([date(entry.date), date(cycle.receivedDate), category, entry.note ?? '', entry.amount, ...attribution(entry)]);
      const group = categories.get(category) ?? { count: 0, amount: 0 };
      categories.set(category, { count: group.count + 1, amount: group.amount + entry.amount });
    }
    for (const entry of cycleFunds) funds.push([date(entry.date), date(cycle.receivedDate), entry.note ?? '', entry.amount, ...attribution(entry)]);

    const cutoff = active && scope === 'range' && end < through ? end : through;
    const report = weeklyReport({ ...cycle, expenses: cycleExpenses }, cutoff);
    for (const week of report.periods) {
      if (scope === 'range' && (week.startDate > end || week.endDate < start)) continue;
      weekly.push([date(cycle.receivedDate), `Week ${week.weekNumber}`,
        date(scope === 'range' && start > week.startDate ? start : week.startDate),
        date(scope === 'range' && end < week.endDate ? end : week.endDate), week.total]);
    }
    for (const entry of report.outside) {
      weekly.push([date(cycle.receivedDate), 'Outside cycle dates', date(entry.date), date(entry.date), entry.total]);
    }
  }
  expenses.sort((a, b) => a[0] - b[0]);
  funds.sort((a, b) => a[0] - b[0]);
  const spend = sum(expenses, (row) => row[4]);
  const fundAmount = sum(funds, (row) => row[3]);
  const analytics = [...categories].map(([category, group]) =>
    [category, group.count, roundMoney(group.amount), spend ? group.amount / spend : 0])
    .sort((a, b) => compareExpenseCategories(a[0], b[0]));
  return { expenses, funds, cycles: cycleRows, weekly, savings, analytics, spend, fundAmount,
    period: scope === 'range' ? `${start} to ${end} (inclusive)` : scope === 'current' ?
      `Current cycle · received ${current.receivedDate}` : 'All recorded data',
    allowance: sum(cycleRows, (row) => row[4]),
    transfers: sum(cycleRows, (row) => row[5]),
    activeBalance: current && !filtered && scope !== 'range' ? remainingBalance(current) : null };
}

export function excelFilename(scope, mode, { start, end, today, archiveDate }) {
  const period = scope === 'range' ? `${start}_to_${end}` : `${scope}_${today}`;
  return `PocketPilot_Excel_Report_${mode}_${archiveDate ? 'archived_' : ''}${period}.xlsx`;
}

const amount = (name, width = 20) => [name, width, currency];
const dated = (name) => [name, 18, dateFormat];
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

export function createExcelWorkbook(ExcelJS, ledger, options) {
  const model = excelReportData(ledger, options);
  const generated = options.generatedAt ?? new Date();
  const book = new ExcelJS.Workbook();
  book.creator = 'PocketPilot';
  book.created = generated;
  book.modified = generated;
  book.title = 'PocketPilot Financial Report';

  function sheet(name, columns, rows, { note, totals, compact = false } = {}) {
    const page = book.addWorksheet(name, { properties: { tabColor: { argb: compact ? 'FF171717' : 'FF777777' } },
      views: [{ state: compact ? 'normal' : 'frozen', ySplit: compact ? 0 : 5, showGridLines: false }] });
    const width = columns.length;
    page.columns = columns.map(([, size]) => ({ width: size }));
    function banner(row, value, font) {
      page.mergeCells(row, 1, row, width);
      page.getCell(row, 1).value = value;
      page.getCell(row, 1).font = { name: 'Arial', color: { argb: 'FF333333' }, ...font };
      page.getCell(row, 1).alignment = { vertical: 'middle', wrapText: true };
    }
    banner(1, compact ? 'PocketPilot | Financial Summary' : name, { size: 16, bold: true });
    const context = [options.mode === 'test' ? 'Test Mode' : 'Real Mode',
      options.archiveDate && `Book archived ${options.archiveDate}`, model.period, options.filterLabel].filter(Boolean).join(' · ');
    banner(2, context, { size: 10, italic: true });
    banner(3, `Generated ${generated.toISOString().slice(0, 16).replace('T', ' ')} UTC`, { size: 10 });
    page.getRow(1).height = 29;
    page.getRow(2).height = context.length > 100 ? 42 : 21;
    page.getRow(3).height = 20;
    const header = page.getRow(5);
    header.values = columns.map(([label]) => label);
    header.height = 29;
    header.eachCell((cell) => {
      cell.fill = fill('FF222222');
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFF8F8F8' } };
      cell.alignment = { vertical: 'middle', wrapText: true };
    });
    const applyRow = (row, total = false) => {
      row.height = row.values.some((value, i) => typeof value === 'string' && value.length > columns[i - 1]?.[1]) ? 33 : 22;
      row.eachCell({ includeEmpty: true }, (cell, i) => {
        cell.fill = fill(total ? 'FFDCDCDC' : row.number % 2 === 0 ? 'FFF1F1F1' : 'FFFFFFFF');
        cell.font = { name: 'Arial', size: 10, bold: total || (compact && i === 2), color: { argb: 'FF222222' } };
        cell.alignment = { vertical: 'middle', horizontal: typeof cell.value === 'number' ? 'right' : 'left',
          indent: typeof cell.value === 'number' ? 1 : 0, wrapText: true };
        if (columns[i - 1]?.[2]) cell.numFmt = columns[i - 1][2];
      });
    };
    for (const values of rows) applyRow(page.addRow(values));
    if (!rows.length) banner(6, 'No records for the selected period.', { size: 10, italic: true });
    if (!compact) page.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + rows.length, column: width } };
    if (totals && rows.length) applyRow(page.addRow(totals), true);
    if (note) {
      const row = Math.max(page.rowCount, 6) + 2;
      banner(row, note, { size: 10, italic: true });
      page.getRow(row).height = 34;
    }
    return page;
  }

  sheet('Financial Summary', [['Measure', 36], amount('Amount'), ['Coverage', 60]], [
    ['Regular allowances received', model.allowance, 'Allowance receipts in the selected period'],
    ['Reserved savings', model.transfers, 'Recorded bookkeeping set-asides on regular allowances'],
    ['Recorded Extra Funds', model.fundAmount, 'Available transactions only'],
    ['Recorded expenses', model.spend, 'Sum of available expense transactions'],
    ['Current spendable balance', model.activeBalance, model.activeBalance === null ? 'Unavailable for this selection' : 'Current ledger snapshot, including carryover'],
  ], { compact: true, note: 'Totals reflect available records. Closed-cycle summaries may contain spending for which individual expenses are unavailable.' });
  sheet('Expenses', [dated('Expense date'), dated('Cycle received'), ['Category', 23], ['Note', 56], amount('Amount'), ...attributionColumns],
    model.expenses, { totals: ['Recorded total', null, null, null, model.spend] });
  sheet('Extra Funds', [dated('Receipt date'), dated('Cycle received'), ['Note', 56], amount('Amount'), ...attributionColumns],
    model.funds, { totals: ['Recorded total', null, null, model.fundAmount],
      note: 'Some older books lack Extra Funds details. The report includes only recorded transactions.' });
  sheet('Allowance Cycles', [dated('Received'), dated('Closed'), ['Status', 13], ['Full cycle days', 16], amount('Regular allowance', 23),
    amount('Reserved transfer'), amount('Recorded expenses'), amount('Archived lifetime spend', 25), amount('Closing / current balance', 29),
    ...attributionColumns],
  model.cycles, { note: 'Dates, status and days describe the full cycle. A custom range includes dated receipts and closing balances only when their event dates are in range. Archived lifetime spend is omitted for custom ranges.' });
  sheet('Weekly Reports', [dated('Cycle received'), ['Reporting week', 23], dated('Start date'), dated('End date'), amount('Recorded spend')],
    model.weekly, { totals: ['Recorded total', null, null, null, model.spend],
      note: 'Weeks are Monday–Sunday and clipped to the cycle and selected range. Legacy expenses outside cycle dates are shown separately.' });
  const category = sheet('Category Analytics', [['Category', 27], ['Transactions', 16], amount('Recorded spend'), ['Share of spend', 20, '0.0%']],
    model.analytics, { totals: ['Total', model.expenses.length, model.spend, model.spend ? 1 : 0] });
  if (model.analytics.length) {
    category.addConditionalFormatting({ ref: `D6:D${5 + model.analytics.length}`, rules: [
      { type: 'dataBar', color: { argb: 'FFB8B8B8' }, gradient: false, showValue: true,
        cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }] },
    ] });
  }
  sheet('Savings Goals and Transfers', [dated('Cycle received'), ['Status', 13], amount('Reserved transfer'), amount('Savings goal', 23),
    amount('Documented Extra Funds', 25), ['Coverage', 60]], model.savings,
  { note: 'Blank cells indicate unavailable details, no set goal, or a value outside the selected period. Transfers are bookkeeping amounts.' });
  return book;
}
