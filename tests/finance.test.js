import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateNewCycle,
  makeCycle,
  remainingBalance,
  spentTotal,
  daySpend,
  dayCount,
} from '../finance.js';

test('10% is set aside and 90% is spendable', () => {
  const cycle = makeCycle(10000, '2026-11-01');
  assert.equal(cycle.transfer, 1000);
  assert.equal(cycle.spendableBase, 9000);
  assert.equal(cycle.carryover, 0);
});

test('optional savings calculates from the new allowance alone at both endpoints', () => {
  for (const [rate, transfer, base] of [[0, 0, 1000], [22.75, 227.5, 772.5], [100, 1000, 0]]) {
    const cycle = makeCycle(1000, '2026-11-16', -50, rate);
    assert.equal(cycle.transfer, transfer);
    assert.equal(cycle.spendableBase, base);
    assert.equal(remainingBalance({ ...cycle, extraFunds: [{ amount: 200 }] }), base + 150);
  }
});

test('surplus carries into the next allowance after only the new allowance is taxed', () => {
  const current = makeCycle(10000, '2026-11-01');
  current.expenses = [{ amount: 7500, date: '2026-11-18' }];
  const closingBalance = remainingBalance(current);
  assert.equal(closingBalance, 1500);

  const next = calculateNewCycle(8000, closingBalance);
  assert.equal(next.transfer, 800);
  assert.equal(next.spendableBase, 7200);
  assert.equal(next.carryover, 1500);
  assert.equal(next.startingBalance, 8700);
});

test('deficit reduces the next cycle starting balance', () => {
  const current = makeCycle(10000, '2026-11-01');
  current.expenses = [{ amount: 9500, date: '2026-11-18' }];
  const closingBalance = remainingBalance(current);
  assert.equal(closingBalance, -500);

  const next = calculateNewCycle(8000, closingBalance);
  assert.equal(next.startingBalance, 6700);
});

test('expenses and daily totals are calculated correctly', () => {
  const cycle = makeCycle(5000, '2026-11-01');
  cycle.expenses = [
    { amount: 40, date: '2026-11-18' },
    { amount: 80, date: '2026-11-18' },
    { amount: 25, date: '2026-11-17' },
  ];
  assert.equal(spentTotal(cycle), 145);
  assert.equal(daySpend(cycle, '2026-11-18'), 120);
});

test('cycle duration handles irregular 26, 35 and 37-day periods', () => {
  assert.equal(dayCount('2026-11-01', '2026-11-27') - 1, 26);
  assert.equal(dayCount('2026-11-01', '2026-12-06') - 1, 35);
  assert.equal(dayCount('2026-11-01', '2026-12-08') - 1, 37);
});

test('invalid allowance is rejected', () => {
  assert.throws(() => calculateNewCycle(0), /greater than zero/);
});
