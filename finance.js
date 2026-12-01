// PocketPilot's small set of money and allowance-cycle calculations.
// Keeping these functions separate makes the rollover rules easy to test.

export function roundMoney(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

export function isValidMoneyAmount(value) {
  return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER / 100 &&
    value === roundMoney(value);
}

export const suggestedSavingsPercent = 10;
export const defaultAutomaticSavings = Object.freeze({ enabled: false, percent: suggestedSavingsPercent });

export function isSavingsPercent(value) {
  return isValidMoneyAmount(value) && value >= 0 && value <= 100;
}

export function calculateNewCycle(allowance, carryover = 0, savingsPercent = suggestedSavingsPercent) {
  const received = roundMoney(allowance);
  const adjustment = roundMoney(carryover);
  if (received <= 0 || !isValidMoneyAmount(received)) throw new Error('Allowance must be greater than zero and within the supported range.');

  if (!isSavingsPercent(savingsPercent)) throw new Error('Savings percentage must be between 0 and 100.');
  const transfer = roundMoney(received * (savingsPercent / 100));
  const spendableBase = roundMoney(received - transfer);

  return {
    transfer,
    spendableBase,
    carryover: adjustment,
    startingBalance: roundMoney(spendableBase + adjustment),
  };
}

export function makeCycle(allowance, date, carryover = 0, savingsPercent = suggestedSavingsPercent) {
  const calculation = calculateNewCycle(allowance, carryover, savingsPercent);
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `cycle-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    allowance: roundMoney(allowance),
    receivedDate: date,
    transfer: calculation.transfer,
    spendableBase: calculation.spendableBase,
    carryover: calculation.carryover,
    savingsGoal: 0,
    expenses: [],
    extraFunds: [],
  };
}

export function spentTotal(cycle) {
  return roundMoney((cycle?.expenses ?? []).reduce((sum, expense) => sum + Number(expense.amount || 0), 0));
}

export function remainingBalance(cycle) {
  const extraFunds = (cycle?.extraFunds || []).reduce(
    (sum, fund) => sum + Number(fund.amount || 0),
    0
  );

  return roundMoney(
    Number(cycle.spendableBase || 0) +
    Number(cycle.carryover || 0) +
    extraFunds -
    spentTotal(cycle)
  );
}

export function hasValidCycleTotals(cycle) {
  const spent = spentTotal(cycle);
  const remaining = remainingBalance(cycle);
  return isValidMoneyAmount(spent) && isValidMoneyAmount(remaining) &&
    isValidMoneyAmount(roundMoney(remaining + spent));
}

export function daySpend(cycle, day) {
  return roundMoney(
    (cycle?.expenses ?? [])
      .filter((expense) => expense.date === day)
      .reduce((sum, expense) => sum + Number(expense.amount || 0), 0)
  );
}

export function dayCount(start, end) {
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return 0;
  return Math.max(1, Math.floor((endDate - startDate) / 86400000) + 1);
}

export function elapsedDays(start, end) {
  return Math.max(0, dayCount(start, end) - 1);
}
