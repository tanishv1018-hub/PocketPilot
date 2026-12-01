import test from 'node:test';
import assert from 'node:assert/strict';
import { spendingAnalytics } from '../analytics.js';

const current = { receivedDate: '2026-11-21', expenses: [] };
const expense = (date, amount, category = 'Food') => ({ date, amount, category });

test('uses inclusive calendar days and sums expenses before finding the peak', () => {
  const cycle = { ...current, expenses: [
    expense('2026-11-21', 50),
    expense('2026-11-21', 25),
    expense('2026-11-22', 75),
    expense('2026-12-01', 1000),
  ] };
  const report = spendingAnalytics(cycle, [], '2026-11-23');
  assert.equal(report.days, 3);
  assert.equal(report.average, 50);
  assert.deepEqual(report.peak, { date: '2026-11-21', total: 75 });
  assert.equal(report.total, 1150);
  assert.deepEqual(report.recentDays.slice(-3).map((day) => day.total), [75, 75, 0]);
});

test('compares completed cycles using archived totals and normalizes for duration', () => {
  const older = { receivedDate: '2026-10-23', closedDate: '2026-11-05', cycleLength: 13, totalSpent: 650 };
  const latest = {
    receivedDate: '2026-11-05', closedDate: '2026-11-21', cycleLength: 16, totalSpent: 800,
    expenses: [expense('2026-11-20', 45, '__proto__')],
  };
  const report = spendingAnalytics({ ...current, expenses: [
    expense('2026-11-21', 30, '__proto__'), expense('2026-11-21', 5, ''),
  ] }, [latest, older], '2026-11-21');
  assert.deepEqual(report.categoryEntries, [['__proto__', 75], ['Other', 5]]);
  assert.equal(report.average, 35);
  assert.deepEqual(report.closedCycles.map(({ total, average }) => [total, average]), [[650, 50], [800, 50]]);
  assert.equal(report.recentDays.at(-2).total, 45);
});

test('limits trends to six completed cycles and handles zero-day records and empty data', () => {
  const history = Array.from({ length: 8 }, (_, i) => ({
    receivedDate: `2026-11-0${i + 1}`, closedDate: `2026-11-0${i + 1}`, cycleLength: 0, totalSpent: 0,
  }));
  const report = spendingAnalytics(current, history, '2026-11-21');
  assert.equal(report.closedCycles.length, 6);
  assert.equal(report.closedCycles[0].date, '2026-11-03');
  assert.equal(report.closedCycles.at(-1).average, null);
  assert.equal(report.average, 0);
  assert.equal(report.peak, null);
  assert.equal(spendingAnalytics(current, [], '2026-11-20').average, null);
});
