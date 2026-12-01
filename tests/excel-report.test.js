import test from 'node:test';
import assert from 'node:assert/strict';
import '../vendor/exceljs.min.js';
import { createExcelWorkbook, excelFilename, excelReportData } from '../excel-report.js';

const history = [{
  id: 'closed', receivedDate: '2026-11-02', closedDate: '2026-11-16',
  cycleLength: 14, allowance: 1000, transfer: 100, totalSpent: 500, closingBalance: 400,
  expenses: [{ date: '2026-11-15', amount: 200, category: 'Food', note: 'Groceries' }],
}];
const currentCycle = {
  id: 'current', receivedDate: '2026-11-16', allowance: 2000, transfer: 200, spendableBase: 1800,
  carryover: 400, savingsGoal: 2500,
  expenses: [
    { date: '2026-11-16', amount: 175, category: '=2+2', note: '=HYPERLINK("https://example.test")' },
    { date: '2026-11-22', amount: 35, category: 'Travel', note: '+10' },
  ],
  extraFunds: [{ date: '2026-11-17', amount: 300, note: '@Gift' }],
};
const ledger = { currentCycle, history };
const options = { scope: 'all', today: '2026-11-25', mode: 'test', generatedAt: new Date('2026-11-26T12:00:00Z') };

test('period models reconcile with actual expenses and preserve missing history', () => {
  const all = excelReportData(ledger, options);
  assert.equal(all.allowance, 3000);
  assert.equal(all.transfers, 300);
  assert.equal(all.spend, 410);
  assert.equal(all.fundAmount, 300);
  assert.equal(all.activeBalance, 2290);
  assert.equal(all.cycles[0][7], 500);
  assert.equal(all.savings[0][3], null);
  assert.equal(all.savings[0][4], null);
  assert.equal(all.savings[1][3], 2500);
  assert.equal(all.analytics.reduce((total, row) => total + row[2], 0), all.spend);
  assert.equal(all.weekly.reduce((total, row) => total + row[4], 0), all.spend);
  const current = excelReportData(ledger, { ...options, scope: 'current' });
  assert.equal(current.cycles.length, 1);
  assert.equal(current.spend, 210);
});

test('reports use recorded savings and expenses instead of today’s allocation preference', () => {
  const mixed = { ...ledger, currentCycle: { ...currentCycle, transfer: 0, spendableBase: 2000 },
    automaticSavings: { enabled: true, percent: 100 } };
  const report = excelReportData(mixed, options);
  assert.equal(report.transfers, history[0].transfer);
  assert.deepEqual(report.savings.map((row) => row[2]), [100, 0]);
  assert.equal(report.weekly.reduce((sum, row) => sum + row[4], 0), 410);
  assert.equal(report.analytics.reduce((sum, row) => sum + row[2], 0), 410);
  const book = createExcelWorkbook(ExcelJS, mixed, options);
  const summary = book.getWorksheet('Financial Summary');
  assert.ok(summary.getColumn(1).values.includes('Reserved savings'));
  assert.ok(!summary.getColumn(3).values.some((value) => String(value).includes('10%')));
});

test('closed cycles report saved Extra Funds and goals without fabricating older details', () => {
  const archived = { ...history[0], savingsGoal: 250,
    extraFunds: [{ date: '2026-11-10', amount: 75, note: 'Extra income' }] };
  const saved = { currentCycle, history: [archived] };
  const all = excelReportData(saved, options);
  assert.equal(all.fundAmount, 375);
  assert.equal(all.funds[0][2], 'Extra income');
  assert.deepEqual(all.savings[0].slice(3), [250, 75, 'Goal at cycle close.']);
  const range = excelReportData(saved, { ...options, scope: 'range', start: '2026-11-10', end: '2026-11-10' });
  assert.equal(range.fundAmount, 75);
  assert.equal(range.savings[0][3], null);
  assert.equal(excelReportData(ledger, options).savings[0][3], null);
});

test('custom dates are inclusive and clip weekly totals and allowance receipts', () => {
  const range = { ...options, scope: 'range', start: '2026-11-15', end: '2026-11-16' };
  const data = excelReportData(ledger, range);
  assert.equal(data.spend, 375);
  assert.equal(data.fundAmount, 0);
  assert.equal(data.allowance, 2000);
  assert.equal(data.transfers, 200);
  assert.equal(data.activeBalance, null);
  assert.equal(data.savings[1][3], null);
  assert.deepEqual(data.weekly.map((row) => row[2].toISOString().slice(0, 10)), ['2026-11-15', '2026-11-16']);
  assert.equal(excelFilename('range', 'test', range), 'PocketPilot_Excel_Report_test_2026-11-15_to_2026-11-16.xlsx');
  assert.throws(() => excelReportData(ledger, { ...range, start: '2026-02-30' }), /valid start/);
  assert.throws(() => excelReportData({ history: [] }, { ...options, scope: 'current' }), /Start an allowance/);
});

test('XLSX round trip keeps typed currency, dates, safe text, panes and styling', async () => {
  const book = createExcelWorkbook(ExcelJS, ledger, options);
  const binary = await book.xlsx.writeBuffer();
  assert.equal(Buffer.from(binary).subarray(0, 2).toString(), 'PK');
  const parsed = new ExcelJS.Workbook();
  await parsed.xlsx.load(binary);
  assert.deepEqual(parsed.worksheets.map(({ name }) => name), [
    'Financial Summary', 'Expenses', 'Extra Funds', 'Allowance Cycles', 'Weekly Reports',
    'Category Analytics', 'Savings Goals and Transfers',
  ]);
  const expenses = parsed.getWorksheet('Expenses');
  assert.equal(expenses.getCell('A7').value.toISOString().slice(0, 10), '2026-11-16');
  assert.equal(expenses.getCell('D7').value, currentCycle.expenses[0].note);
  assert.equal(expenses.getCell('D7').type, ExcelJS.ValueType.String);
  assert.equal(expenses.getCell('C7').type, ExcelJS.ValueType.String);
  assert.equal(expenses.getCell('E7').value, 175);
  assert.match(expenses.getCell('E7').numFmt, /₹/);
  assert.equal(expenses.getCell('E9').font.bold, true);
  assert.equal(expenses.getCell('E9').value, 410);
  assert.notEqual(expenses.getCell('A6').fill.fgColor.argb, expenses.getCell('A7').fill.fgColor.argb);
  assert.equal(expenses.views[0].ySplit, 5);
  assert.equal(expenses.autoFilter, 'A5:G8');
  assert.ok(expenses.getColumn(4).width >= 48);
  assert.match(parsed.getWorksheet('Financial Summary').getCell('A3').value, /2026-11-26 12:00 UTC/);
  assert.equal(parsed.getWorksheet('Category Analytics').conditionalFormattings.length, 1);
  assert.equal(parsed.getWorksheet('Category Analytics').conditionalFormattings[0].rules[0].color.argb, 'FFB8B8B8');
});

test('empty workbooks have all seven sheets and informative empty states', () => {
  const book = createExcelWorkbook(ExcelJS, { currentCycle: null, history: [] }, options);
  assert.equal(book.worksheets.length, 7);
  for (const page of book.worksheets.slice(1)) assert.match(page.getCell('A6').value, /No records/);
});
