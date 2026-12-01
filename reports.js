import { roundMoney } from './finance.js';

const DAY = 86400000;
const midnight = (date) => Date.parse(`${date}T00:00:00Z`);
const isoDate = (time) => new Date(time).toISOString().slice(0, 10);

export function weeklyReport(cycle, today) {
  const start = midnight(cycle.receivedDate);
  const end = cycle.closedDate ? midnight(cycle.closedDate) - DAY : midnight(today);
  const firstMonday = start - ((new Date(start).getUTCDay() + 6) % 7) * DAY;
  const periods = [];
  for (let monday = firstMonday; start <= end && monday <= end; monday += 7 * DAY) {
    periods.push({
      cycleStartDate: cycle.receivedDate,
      weekNumber: periods.length + 1,
      startDate: isoDate(Math.max(start, monday)),
      endDate: isoDate(Math.min(end, monday + 6 * DAY)),
      total: 0,
    });
  }

  const outsideByDate = new Map();
  for (const expense of cycle.expenses ?? []) {
    const date = midnight(expense.date);
    if (date >= start && date <= end) {
      periods[Math.floor((date - firstMonday) / (7 * DAY))].total += expense.amount;
    } else {
      outsideByDate.set(expense.date, (outsideByDate.get(expense.date) ?? 0) + expense.amount);
    }
  }
  for (const period of periods) period.total = roundMoney(period.total);
  const outside = [...outsideByDate].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amount]) => ({ cycleStartDate: cycle.receivedDate, date, total: roundMoney(amount) }));
  return { periods, outside };
}
