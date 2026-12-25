import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day, emojiInput, month } from './calendar.js';

export const expenseKinds = ['monthly', 'limit', 'periodic', 'once'] as const;
export type ExpenseKind = typeof expenseKinds[number];

export const moneyAmount = z.number().min(0.01).max(999_999_999).multipleOf(0.01);
const plannedAmount = z.number().min(0).max(999_999_999).multipleOf(0.01);
const title = z.string().trim().min(1).max(60).refine(text => !text.includes('\0'));

/**
 * monthly: a payment every month, with an optional day; limit: a cap for the month;
 * periodic: every N months counted from startsOn; once: a single payment on startsOn.
 * split says how much of the expense each salary covers. An empty split means the amount is not known yet.
 */
const split = z.array(z.object({ day: z.number().int().min(1).max(31), amount: moneyAmount }).strict()).max(31)
  .refine(items => new Set(items.map(item => item.day)).size === items.length);
export type Split = z.infer<typeof split>;

export const expenseInput = z.object({
  title,
  emoji: emojiInput.nullable(),
  kind: z.enum(expenseKinds),
  split,
  uncertain: z.boolean(),
  dueDay: z.number().int().min(1).max(31).nullable(),
  everyMonths: z.number().int().min(2).max(60).nullable(),
  startsOn: day.nullable(),
  remind: z.boolean(),
}).strict().superRefine((item, context) => {
  const dated = item.kind === 'periodic' || item.kind === 'once';
  if (dated !== (item.startsOn !== null)) context.addIssue({ code: 'custom', message: 'Укажи дату платежа.' });
  if ((item.kind === 'periodic') !== (item.everyMonths !== null)) context.addIssue({ code: 'custom', message: 'Укажи, раз в сколько месяцев платить.' });
  if (item.kind !== 'monthly' && item.dueDay !== null) context.addIssue({ code: 'custom', message: 'Проверь, как часто бывает трата.' });
});
export type ExpenseInput = z.infer<typeof expenseInput>;
export type Expense = ExpenseInput & { id: string; createdOn: string; deletedOn: string | null; version: number };

export const paymentInput = z.object({
  id: z.uuid(), expenseId: z.uuid().nullable(), title: title.nullable(), date: day, amount: moneyAmount,
}).strict().refine(item => !!item.expenseId !== !!item.title, 'Выбери категорию или напиши, на что ушли деньги.');
export type Payment = z.infer<typeof paymentInput>;
export const incomeInput = z.object({ id: z.uuid(), title, date: day, amount: moneyAmount }).strict();
export type Income = z.infer<typeof incomeInput>;
export const monthPlanInput = z.object({ split: split.nullable() }).strict();
export const salaryInput = z.object({
  month, scope: z.enum(['month', 'all']),
  amounts: z.array(z.object({ day: z.number().int().min(1).max(31), amount: plannedAmount }).strict()).min(1).max(31)
    .refine(items => new Set(items.map(item => item.day)).size === items.length),
}).strict();

export type MonthPlan = { month: string; expenseId: string; split: Split };
export type Salary = { day: number; amount: number };
export type Saving = { month: string; target: number; saved: number };
export type Finance = {
  today: string; paydays: number[]; salary: Salary[]; monthSalary: (Salary & { month: string })[]; incomes: Income[];
  expenses: Expense[]; plans: MonthPlan[]; payments: Payment[]; savings: Saving[];
};

const round = (value: number) => Math.round(value * 100) / 100;
export const total = (values: number[]) => round(values.reduce((sum, value) => sum + value, 0));
export const monthOf = (date: string) => date.slice(0, 7);
export const addMonths = (value: string, months: number) => Temporal.PlainYearMonth.from(value).add({ months }).toString();
const monthsBetween = (from: string, to: string) =>
  Temporal.PlainYearMonth.from(from).until(Temporal.PlainYearMonth.from(to), { largestUnit: 'month' }).months;
const dayIn = (value: string, number: number) => {
  const first = Temporal.PlainDate.from(value + '-01');
  return first.with({ day: Math.min(number, first.daysInMonth) }).toString();
};

type Schedule = Pick<Expense, 'kind' | 'dueDay' | 'everyMonths' | 'startsOn' | 'createdOn' | 'deletedOn'>;

/** Whether the rule itself puts the expense into the month, ignoring amounts set for a single month. */
export function scheduledIn(item: Schedule, value: string) {
  if (value < monthOf(item.createdOn) || item.deletedOn && value >= monthOf(item.deletedOn)) return false;
  if (item.kind === 'once') return monthOf(item.startsOn!) === value;
  if (item.kind !== 'periodic') return true;
  const passed = monthsBetween(monthOf(item.startsOn!), value);
  return passed >= 0 && passed % item.everyMonths! === 0;
}

export function dueDate(item: Schedule, value: string) {
  if (!scheduledIn(item, value)) return null;
  if (item.kind === 'periodic' || item.kind === 'once') return dayIn(value, Number(item.startsOn!.slice(8)));
  return item.dueDay ? dayIn(value, item.dueDay) : null;
}

export function nextDue(item: Schedule, after: string) {
  for (let index = 1; index <= 60; index++) {
    const date = dueDate(item, addMonths(after, index));
    if (date) return date;
  }
  return null;
}

export const splitTotal = (value: Split) => total(value.map(share => share.amount));

/** What each salary covers in a month, or null when the expense is not in it. */
export function plannedFor(item: Expense, value: string, plans: MonthPlan[]) {
  const own = plans.find(plan => plan.expenseId === item.id && plan.month === value);
  if (own) return own.split;
  return scheduledIn(item, value) ? item.split : null;
}

export type ExpenseRow = { item: Expense; split: Split; plan: number; spent: number; expected: number; due: string | null; payments: Payment[] };

export function monthSummary(data: Finance, value: string) {
  const past = value < monthOf(data.today);
  const payments = data.payments.filter(payment => monthOf(payment.date) === value);
  const rows = data.expenses.flatMap((item): ExpenseRow[] => {
    const own = payments.filter(payment => payment.expenseId === item.id);
    const planned = plannedFor(item, value, data.plans);
    const plan = splitTotal(planned ?? []);
    if (!own.length && (planned === null || past && !plan)) return [];
    const spent = total(own.map(payment => payment.amount));
    const due = dueDate(item, value);
    // A dated payment that has been made is settled, even when it cost less than planned.
    const settled = past || due !== null && own.length > 0 && planned?.length === 1;
    return [{ item, split: planned ?? [], plan, spent, due, payments: own, expected: settled ? spent : Math.max(plan, spent) }];
  });
  const other = payments.filter(payment => payment.expenseId === null);
  const otherSpent = total(other.map(payment => payment.amount));
  const salary = data.paydays.map(number => ({
    day: number,
    date: payDate(value, number),
    amount: (data.monthSalary.find(item => item.month === value && item.day === number) ??
      data.salary.find(item => item.day === number))?.amount ?? 0,
  }));
  const incomes = data.incomes.filter(item => monthOf(item.date) === value);
  const saving = data.savings.find(item => item.month === value) ?? { month: value, target: 0, saved: 0 };
  const income = total([...salary, ...incomes].map(item => item.amount));
  const expected = total([...rows.map(row => row.expected), otherSpent]);
  const savings = past ? saving.saved : Math.max(saving.target, saving.saved);
  return {
    past, rows, other, otherSpent, salary, incomes, income, saving, savings, expected,
    plan: total(rows.map(row => row.plan)),
    uncertain: total(rows.filter(row => row.item.uncertain).map(row => row.expected)),
    spent: total([...rows.map(row => row.spent), otherSpent]),
    left: round(income - expected - savings),
  };
}
export type MonthSummary = ReturnType<typeof monthSummary>;

/** Salary that falls on a weekend arrives on the preceding Friday. */
export function payDate(value: string, number: number) {
  const date = Temporal.PlainDate.from(dayIn(value, number));
  return date.subtract({ days: Math.max(0, date.dayOfWeek - 5) }).toString();
}

/** What every salary of the month has to cover. Shares left on a day that is no longer a payday go to the first salary. */
export function salaryPlans(data: Finance, value: string) {
  const { salary, rows } = monthSummary(data, value);
  return salary.map((item, index) => {
    const shares = rows.flatMap(row => {
      const amount = total(row.split.filter(share => share.day === item.day || index === 0 && !data.paydays.includes(share.day))
        .map(share => share.amount));
      return amount ? [{ item: row.item, amount, paid: row.spent >= row.plan }] : [];
    });
    const planned = total(shares.map(share => share.amount));
    return { ...item, shares, planned, left: round(item.amount - planned) };
  });
}

/** The next part of a payment that is split between salaries, or what is left of it. */
export function nextShare({ split: shares, plan, spent }: Pick<ExpenseRow, 'split' | 'plan' | 'spent'>) {
  let covered = 0;
  for (const { amount } of shares) {
    covered = round(covered + amount);
    if (covered > spent) return round(covered - spent);
  }
  return Math.max(0, round(plan - spent));
}

/** What all current expenses cost in an average month, with rare payments spread over their interval. */
export function averageMonth(expenses: Expense[]) {
  return total(expenses.filter(item => !item.deletedOn && item.kind !== 'once')
    .map(item => splitTotal(item.split) / (item.everyMonths ?? 1)));
}

export function duePayments(data: Pick<Finance, 'expenses' | 'plans' | 'payments'>, date: string) {
  const value = monthOf(date);
  return data.expenses.filter(item => item.remind && dueDate(item, value) === date &&
    !data.payments.some(payment => payment.expenseId === item.id && monthOf(payment.date) === value))
    .map(item => ({ item, date, amount: splitTotal(plannedFor(item, value, data.plans) ?? []) }))
    // A payment set to zero for this month is skipped on purpose; one without an amount is still worth a reminder.
    .filter(({ item, amount }) => amount > 0 || !item.split.length);
}
