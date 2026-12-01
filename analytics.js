import { elapsedDays, roundMoney } from './finance.js';
import { compareExpenseCategories, expenseCategory } from './ledger-model.js';

const DAY = 86400000;

export function spendingAnalytics(current, history, today) {
  const categories = new Map();
  const daily = new Map();
  const currentDaily = new Map();
  for (const cycle of [...history, current]) {
    for (const { date, category, amount } of cycle.expenses ?? []) {
      const label = expenseCategory(category) || 'Other';
      categories.set(label, (categories.get(label) ?? 0) + amount);
      daily.set(date, (daily.get(date) ?? 0) + amount);
      if (cycle === current && date >= current.receivedDate && date <= today) {
        currentDaily.set(date, (currentDaily.get(date) ?? 0) + amount);
      }
    }
  }

  const total = roundMoney([...categories.values()].reduce((sum, amount) => sum + amount, 0));
  const categoryEntries = [...categories].map(([label, amount]) => [label, roundMoney(amount)])
    .sort((a, b) => compareExpenseCategories(a[0], b[0]));
  const todayTime = Date.parse(`${today}T00:00:00Z`);
  const recentDays = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(todayTime - (6 - index) * DAY).toISOString().slice(0, 10);
    return { date, total: roundMoney(daily.get(date) ?? 0) };
  });

  const days = today < current.receivedDate ? 0 : elapsedDays(current.receivedDate, today) + 1;
  const currentTotal = roundMoney([...currentDaily.values()].reduce((sum, amount) => sum + amount, 0));
  const average = days ? roundMoney(currentTotal / days) : null;
  const peak = [...currentDaily].map(([date, amount]) => ({ date, total: roundMoney(amount) }))
    .sort((a, b) => b.total - a.total || a.date.localeCompare(b.date))[0] ?? null;

  const closedCycles = history.filter(({ closedDate }) => closedDate <= today)
    .slice().sort((a, b) => a.closedDate.localeCompare(b.closedDate) || a.receivedDate.localeCompare(b.receivedDate))
    .slice(-6).map((cycle) => ({
      date: cycle.receivedDate,
      end: cycle.closedDate,
      days: cycle.cycleLength,
      total: cycle.totalSpent,
      average: cycle.cycleLength > 0 ? roundMoney(cycle.totalSpent / cycle.cycleLength) : null,
    }));

  return { total, categoryEntries, recentDays, average, peak, days, closedCycles };
}
