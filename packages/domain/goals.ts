import { z } from 'zod';
import { Temporal } from '@js-temporal/polyfill';
import { colors, day, emojiInput } from './calendar.js';

export const goalKinds = ['entries', 'habit', 'daily', 'emotion'] as const;
export const goalPeriods = ['day', 'week', 'month', 'year'] as const;
export const goalYear = z.number().int().min(1900).max(9999);

export const goalInput = z.object({
  title: z.string().trim().min(1, 'Укажи название цели.').max(120),
  kind: z.enum(goalKinds),
  startsOn: day,
  color: z.enum(colors),
  emoji: emojiInput.nullable(),
  unit: z.string().trim().min(1).max(24).nullable(),
  routine: z.enum(['morning', 'evening']).nullable(),
}).strict().refine(goal =>
  (goal.kind === 'habit' || goal.routine === null) &&
  ((goal.kind === 'daily' || goal.kind === 'entries') || goal.unit === null),
  'Проверь настройки способа записи.');

export const activityAmount = z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/, 'Введи число с точностью до двух знаков после запятой.');
const entryAmount = z.string().regex(/^-?\d{1,12}(?:\.\d{1,2})?$/, 'Введи число с точностью до двух знаков после запятой.');
const amount = activityAmount.refine(value => Number(value) > 0, 'Норма должна быть больше нуля.');
const target = z.object({ period: z.enum(goalPeriods), from: day, amount: amount.nullable() }).strict();
export const goalWrite = z.object({ goal: goalInput, target: target.optional() }).strict()
  .refine(({ goal, target }) => !target || target.from >= goal.startsOn,
    'Дата нормы должна быть в пределах активных дат цели.');

export type GoalInput = z.infer<typeof goalInput>;
export type GoalTarget = z.infer<typeof target>;
export type Goal = GoalInput & {
  id: string; year: number; version: number; targets: GoalTarget[];
  stopsOn: string | null;
  health?: { lastSync: string | null } | null;
  dayActivity?: { id: string; version: number; status: 'done' | 'skipped' } | null;
  steps?: number | null;
};
export type GoalFact = { id: string; date: string; amount: string | null; done: boolean };
export type GoalProgress = { amount: number | null; done: number; skipped: number; dates: string[] };
export type SavingsMonth = { month: string; amount: number; target: number | null };
export type MoneyGoal = Pick<Goal, 'id' | 'title' | 'unit' | 'startsOn' | 'stopsOn'> & {
  amount: number; target: number | null; months: SavingsMonth[];
};
export type StepsGoal = Pick<Goal, 'id' | 'title' | 'startsOn' | 'stopsOn' | 'targets'> & {
  days: Partial<Record<string, number>>;
  annual: number;
};
export type MonthlyGoal = Goal & { progress: GoalProgress };

export function activeGoalOn(goal: Pick<Goal, 'startsOn' | 'stopsOn'>, date: string) {
  return date >= goal.startsOn && (!goal.stopsOn || date < goal.stopsOn);
}

export function goalProgress(goal: Goal, facts: GoalFact[], first: string, last: string, today: string): GoalProgress {
  const period = facts.filter(fact => fact.date >= first && fact.date <= last);
  const dates = period.filter(fact => fact.done && fact.date <= today).map(fact => fact.date);
  const amounts = period.flatMap(fact => fact.amount === null ? [] : [fact.amount]);
  // PostgreSQL returns totals scaled to two decimal places. Add cents before converting to display units.
  const amount = amounts.length ? Number(amounts.reduce((sum, value) => sum + BigInt(value.replace('.', '')), 0n)) / 100 : null;
  const start = first > goal.startsOn ? first : goal.startsOn;
  let end = last < today ? last : today;
  if (goal.stopsOn && goal.stopsOn <= end) end = Temporal.PlainDate.from(goal.stopsOn).subtract({ days: 1 }).toString();
  const elapsed = start <= end ? Temporal.PlainDate.from(start).until(end).days + 1 : 0;
  return { amount, dates, done: dates.length, skipped: goal.kind === 'habit' ? elapsed - dates.length : 0 };
}

export function annualTarget(goal: Goal, first: string, last: string, today: string): number | null {
  const start = first > goal.startsOn ? first : goal.startsOn;
  const end = goal.stopsOn && goal.stopsOn <= last ? Temporal.PlainDate.from(goal.stopsOn).subtract({ days: 1 }).toString() : last;
  const reference = today < start ? start : today > end ? end : today;
  const amountOn = (period: GoalTarget['period'], date: string) =>
    Number(goal.targets.findLast(target => target.period === period && target.from <= date)?.amount ?? 0);
  const annual = amountOn('year', reference);
  if (annual) return annual;
  const totals = { month: 0, week: 0, day: 0 };
  for (let date = Temporal.PlainDate.from(start); date.toString() <= end; date = date.add({ days: 1 })) {
    const key = date.toString();
    totals.month += amountOn('month', key) / date.daysInMonth;
    totals.week += amountOn('week', key) / 7;
    totals.day += amountOn('day', key);
  }
  const target = totals.month || totals.week || totals.day;
  return target ? Math.round(target * 100) / 100 : null;
}

export function moneyProgress(goal: Goal, facts: GoalFact[], year: number, today: string): MoneyGoal {
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  const monthlyTargets = goal.targets.filter(target => target.period === 'month' && target.from <= last);
  const firstNorm = monthlyTargets.find(target => target.amount !== null);
  let annualCents = 0;
  const months = Array.from({ length: 12 }, (_, index) => {
    const start = Temporal.PlainDate.from(first).add({ months: index });
    const end = start.with({ day: start.daysInMonth }).toString();
    const lastActive = goal.stopsOn && goal.stopsOn <= end
      ? Temporal.PlainDate.from(goal.stopsOn).subtract({ days: 1 }).toString() : end;
    const active = goal.startsOn <= lastActive && start.toString() <= lastActive;
    const target = active ? monthlyTargets.findLast(item => item.from <= lastActive) : undefined;
    // The mountain covers all twelve months, even when tracking starts late in the year.
    const annualNorm = monthlyTargets.findLast(item => item.from <= end) ?? firstNorm;
    annualCents += Math.round(Number(annualNorm?.amount ?? 0) * 100);
    return {
      month: start.toPlainYearMonth().toString(),
      amount: goalProgress(goal, facts, start.toString(), end, today).amount ?? 0,
      target: target?.amount ? Number(target.amount) : null,
    };
  });
  return {
    id: goal.id, title: goal.title, unit: goal.unit, startsOn: goal.startsOn, stopsOn: goal.stopsOn, months,
    amount: goalProgress(goal, facts, first, last, today).amount ?? 0,
    target: annualCents ? annualCents / 100 : annualTarget(goal, first, last, today),
  };
}

export const activityInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('habit'), date: day, status: z.enum(['done', 'skipped']) }).strict(),
  z.object({ kind: z.literal('daily'), date: day, amount: activityAmount }).strict(),
  z.object({ kind: z.literal('entries'), date: day, amount: entryAmount }).strict(),
]);
export type ActivityInput = z.infer<typeof activityInput>;
export type ActivityRecord = ActivityInput & { id: string; version: number };
export type HabitMark = Extract<ActivityRecord, { kind: 'habit' }>;
export type WeeklyHabit = Pick<Goal, 'id' | 'title' | 'color' | 'startsOn' | 'stopsOn'> & { marks: HabitMark[] };
type ActivityTotals = { amount: string | null; done: number; skipped: number };
export type GoalActivity = { records: ActivityRecord[]; month: ActivityTotals; year: ActivityTotals };
