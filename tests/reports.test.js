import test from 'node:test';
import assert from 'node:assert/strict';
import { elapsedDays, isValidMoneyAmount } from '../finance.js';
import { weeklyReport } from '../reports.js';

test('uses Day 0 and consistent elapsed days for 10- and 15-day cycles', () => {
  assert.equal(elapsedDays('2026-11-21', '2026-11-21'), 0);
  assert.equal(elapsedDays('2026-11-21', '2026-12-01'), 10);
  assert.equal(elapsedDays('2026-12-01', '2026-12-16'), 15);
  assert.equal(elapsedDays('2026-11-01', '2026-11-03'), 2);
});

test('clips partial weeks and keeps Monday and Sunday in their calendar weeks', () => {
  const expenses = [
    { date: '2026-11-18', amount: 0.1 },
    { date: '2026-11-22', amount: 0.2 },
    { date: '2026-11-23', amount: 5 },
    { date: '2026-12-06', amount: 3 },
    { date: '2026-12-07', amount: 7 },
  ];
  const cycle = { receivedDate: '2026-11-18', closedDate: '2026-12-09', expenses };
  const { periods, outside } = weeklyReport(cycle, '2026-12-09');
  assert.deepEqual(periods.map(({ weekNumber, startDate, endDate, total }) =>
    [weekNumber, startDate, endDate, total]), [
    [1, '2026-11-18', '2026-11-22', 0.3],
    [2, '2026-11-23', '2026-11-29', 5],
    [3, '2026-11-30', '2026-12-06', 3],
    [4, '2026-12-07', '2026-12-08', 7],
  ]);
  assert.deepEqual(outside, []);
});

test('excludes the Monday rollover boundary and reports legacy expenses separately', () => {
  const cycle = {
    receivedDate: '2026-11-16', closedDate: '2026-11-23',
    expenses: [
      { date: '2026-11-15', amount: 4 },
      { date: '2026-11-23', amount: 10 },
      { date: '2026-11-23', amount: 20 },
    ],
  };
  const { periods, outside } = weeklyReport(cycle, '2026-11-23');
  assert.deepEqual(periods.map(({ endDate, total }) => [endDate, total]), [['2026-11-22', 0]]);
  assert.deepEqual(outside.map(({ date, total }) => [date, total]),
    [['2026-11-15', 4], ['2026-11-23', 30]]);
});

test('includes today for active reporting and begins numbering at Week 1 on Day 0', () => {
  const cycle = { receivedDate: '2026-11-23', expenses: [{ date: '2026-11-23', amount: 99 }] };
  const report = weeklyReport(cycle, '2026-11-23');
  assert.deepEqual(report.periods, [{
    cycleStartDate: '2026-11-23', weekNumber: 1,
    startDate: '2026-11-23', endDate: '2026-11-23', total: 99,
  }]);
  assert.deepEqual(weeklyReport(cycle, '2026-11-22').periods, []);
});

test('accepts cent precision and rejects rounding-only or overflowing user input', () => {
  for (const value of [0, 0.01, 1.05, 10000.99]) assert.equal(isValidMoneyAmount(value), true);
  for (const value of [0.001, 2.555, Infinity, 1e308, NaN]) assert.equal(isValidMoneyAmount(value), false);
});
