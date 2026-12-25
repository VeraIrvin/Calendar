import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { today } from '../../packages/domain/calendar.js';
import { addMonths, dueDate, duePayments, monthOf, payDate, plannedFor, salaryPlans, splitTotal } from '../../packages/domain/finance.js';
import type { Expense } from '../../packages/domain/finance.js';
import { addPayment, readFinance, readReminders } from './finance.js';
import type { Answer, Button } from './telegram-calendar.js';

const rubles = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const name = (item: Expense) => (item.emoji ? item.emoji + ' ' : '') + item.title;
export const paymentButton = /^paid:(\d{4}-\d{2}-\d{2}):([a-f0-9-]{36})$/;

function financeRow(): Button[][] {
  const origin = process.env.PLANNER_ORIGIN;
  return origin?.startsWith('https://') ? [[{ text: 'Открыть финансы', url: origin + '/finance' }]] : [];
}

/** On a payday, what this salary has to cover. */
async function salaryLines(date: Temporal.PlainDate) {
  const data = await readFinance(date);
  const month = monthOf(date.toString());
  return [month, addMonths(month, 1)].flatMap(value => salaryPlans(data, value)
    .filter(plan => plan.shares.length && payDate(value, plan.day) === date.toString()).flatMap(plan => [
      `💰 Сегодня зарплата${plan.amount ? ' ' + rubles.format(plan.amount) + ' ₽' : ''}. С неё по плану:`,
      ...plan.shares.map(share => `${share.paid ? '✅ ' : ''}${name(share.item)} · ${share.amount ? rubles.format(share.amount) + ' ₽' : 'уже отложено'}`),
      ...(plan.amount ? ['', `${plan.left < 0 ? 'Не хватит' : 'Останется'} ${rubles.format(Math.abs(plan.left))} ₽`] : []),
    ]));
}

/** Payday plan and payments due today and tomorrow that are not recorded yet. Returns null when there is nothing to say. */
export async function paymentReminders(date: Temporal.PlainDate): Promise<Answer | null> {
  const data = await readReminders(date);
  const days = [['Сегодня', date], ['Завтра', date.add({ days: 1 })]] as const;
  const lines = await salaryLines(date);
  const keyboard: Button[][] = [];
  for (const [label, value] of days) {
    const due = duePayments(data, value.toString());
    if (due.length) lines.push(...(lines.length ? [''] : []), label + ' нужно оплатить:');
    for (const { item, amount } of due) {
      lines.push(`${name(item)} · ${amount ? rubles.format(amount) + ' ₽' : 'сумма не указана'}`);
      if (amount) keyboard.push([{ text: `Оплачено: ${name(item)}`, callback_data: `paid:${value}:${item.id}` }]);
    }
  }
  return lines.length ? { text: lines.join('\n'), keyboard: [...keyboard, ...financeRow()] } : null;
}

/** Records the planned amount once and returns the remaining buttons, or null when the button is stale. */
export async function confirmPayment(data: string, shown: string[]): Promise<Button[][] | null> {
  const [, due, id] = paymentButton.exec(data) ?? [];
  const current = today();
  if (!id || Math.abs(Temporal.PlainDate.from(due).until(current).days) > 31) return null;
  const month = monthOf(due);
  const { expenses, plans, payments } = await readReminders(Temporal.PlainDate.from(due));
  const item = expenses.find(expense => expense.id === id);
  const amount = item && splitTotal(plannedFor(item, month, plans) ?? []);
  if (!item || !amount || dueDate(item, month) !== due) return null;
  if (!payments.some(payment => payment.expenseId === id && monthOf(payment.date) === month)) {
    // The same button always writes the same record, so a repeated tap cannot pay twice.
    const hash = createHash('sha256').update(data).digest('hex');
    const record = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    const date = monthOf(current.toString()) === month ? current.toString() : due;
    await addPayment({ id: record, expenseId: id, title: null, date, amount });
  }
  const state = await readReminders(Temporal.PlainDate.from(due).subtract({ months: 1 }));
  const rows = shown.flatMap((value): Button[][] => {
    const [, date, other] = paymentButton.exec(value) ?? [];
    const expense = state.expenses.find(candidate => candidate.id === other);
    if (!expense) return [];
    const paid = state.payments.some(payment => payment.expenseId === other && monthOf(payment.date) === monthOf(date));
    return [[{ text: (paid ? '✅ ' : 'Оплачено: ') + name(expense), callback_data: value }]];
  });
  return [...rows, ...financeRow()];
}
