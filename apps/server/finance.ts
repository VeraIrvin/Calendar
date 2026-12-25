import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { month } from '../../packages/domain/calendar.js';
import {
  addMonths, expenseInput, incomeInput, monthOf, monthPlanInput, paymentInput, plannedFor, reserveInput, salaryInput, scheduledIn,
} from '../../packages/domain/finance.js';
import type { Expense, Finance, Income, MonthPlan, Payment, Salary, Saving } from '../../packages/domain/finance.js';
import { readPaydays } from './calendar-settings.js';
import { pool, transaction } from './db.js';

const params = z.object({ id: z.uuid() });
const planParams = params.extend({ month });
const version = z.number().int().min(1).max(2_147_483_646);
const createExpense = z.object({ id: z.uuid(), from: month.optional(), expense: expenseInput }).strict();
const updateExpense = z.object({ version, expense: expenseInput }).strict();
const removeExpense = z.object({ version }).strict();
const history = 24;
const horizon = 12;

const invalid = (reply: FastifyReply, error?: z.ZodError) => reply.code(400).send({
  message: error?.issues.find(issue => issue.code === 'custom' && issue.message !== 'Invalid input')?.message ?? 'Проверь сумму и дату.',
});
const conflict = (reply: FastifyReply) => reply.code(409).send({ message: 'Запись уже изменилась. Открой её заново.' });

const expenseColumns = `id, title, emoji, kind, split, uncertain, due_day AS "dueDay", every_months AS "everyMonths",
  to_char(starts_on,'YYYY-MM-DD') AS "startsOn", remind, to_char(created_on,'YYYY-MM-DD') AS "createdOn",
  to_char(deleted_on,'YYYY-MM-DD') AS "deletedOn", version`;
const planColumns = `expense_id AS "expenseId", to_char(month,'YYYY-MM') AS month, split`;

/** Changing an expense must not rewrite finished months, so their plans are stored before the change. */
async function freezeExpense(client: PoolClient, id: string, today: Temporal.PlainDate) {
  const { rows: [item] } = await client.query<Expense>(`SELECT ${expenseColumns} FROM planner_expense WHERE id=$1 FOR UPDATE`, [id]);
  if (!item) return;
  for (let value = monthOf(item.createdOn); value < monthOf(today.toString()); value = addMonths(value, 1)) {
    await client.query('INSERT INTO planner_expense_month(expense_id,month,split) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [id, value + '-01', JSON.stringify(plannedFor(item, value, []) ?? [])]);
  }
  return item;
}

async function readSavings(from: string, count: number): Promise<Saving[]> {
  const { rows } = await pool.query<Saving>(`
    SELECT to_char(m,'YYYY-MM') AS month,
      coalesce((SELECT sum(t.amount) FROM planner_goal g CROSS JOIN LATERAL (
        SELECT amount FROM planner_goal_target WHERE goal_id=g.id AND period='month' AND effective_on < m + interval '1 month'
        ORDER BY effective_on DESC LIMIT 1) t
        WHERE g.kind='entries' AND g.unit='₽' AND g.starts_on < m + interval '1 month' AND (g.stops_on IS NULL OR g.stops_on > m)
      ), 0)::float8 AS target,
      coalesce((SELECT sum(a.amount) FROM planner_goal_activity a JOIN planner_goal g ON g.id=a.goal_id
        WHERE g.kind='entries' AND g.unit='₽' AND a.recorded_on >= m AND a.recorded_on < m + interval '1 month'), 0)::float8 AS saved
    FROM generate_series($1::date::timestamp, $1::date + ($2 - 1) * interval '1 month', '1 month') m ORDER BY m
  `, [from + '-01', count]);
  return rows;
}

async function readBasics(from: string) {
  const [expenses, plans, payments] = await Promise.all([
    pool.query<Expense>(`SELECT ${expenseColumns} FROM planner_expense ORDER BY created_at, id`),
    pool.query<MonthPlan>(`SELECT ${planColumns} FROM planner_expense_month WHERE month >= $1`, [from + '-01']),
    pool.query<Payment>(`SELECT id, expense_id AS "expenseId", title, to_char(spent_on,'YYYY-MM-DD') AS date, amount::float8 AS amount
      FROM planner_payment WHERE spent_on >= $1 ORDER BY spent_on DESC, id`, [from + '-01']),
  ]);
  return { expenses: expenses.rows, plans: plans.rows, payments: payments.rows };
}

export async function readFinance(today: Temporal.PlainDate): Promise<Finance> {
  const from = addMonths(monthOf(today.toString()), -history);
  const [basics, paydays, salary, monthSalary, incomes, reserves, savings] = await Promise.all([
    readBasics(from),
    readPaydays(),
    pool.query<Salary>('SELECT payday AS day, amount::float8 AS amount FROM planner_salary ORDER BY payday'),
    pool.query<Salary & { month: string }>(
      `SELECT to_char(month,'YYYY-MM') AS month, payday AS day, amount::float8 AS amount FROM planner_salary_month WHERE month >= $1`, [from + '-01']),
    pool.query<Income>(`SELECT id, title, to_char(received_on,'YYYY-MM-DD') AS date, amount::float8 AS amount, vacation
      FROM planner_income WHERE received_on >= $1 ORDER BY received_on, title, id`, [from + '-01']),
    pool.query<MonthPlan>(`SELECT ${planColumns} FROM planner_expense_reserve WHERE month >= $1`, [from + '-01']),
    readSavings(from, history + horizon),
  ]);
  return { today: today.toString(), paydays, salary: salary.rows, monthSalary: monthSalary.rows, incomes: incomes.rows, reserves: reserves.rows, ...basics, savings };
}

/** Expenses with this month's payments only: enough to decide what to remind about. */
export const readReminders = (today: Temporal.PlainDate) => readBasics(monthOf(today.toString()));

export async function addPayment({ id, expenseId, title, date, amount }: Payment) {
  const { rowCount } = await pool.query(`INSERT INTO planner_payment(id,expense_id,title,spent_on,amount)
    SELECT $1,$2::uuid,$3,$4,$5 WHERE $2::uuid IS NULL OR EXISTS (SELECT 1 FROM planner_expense WHERE id=$2)
    ON CONFLICT (id) DO NOTHING`, [id, expenseId, title, date, amount]);
  return !!rowCount;
}

export async function registerFinance(app: FastifyInstance, currentDay: () => Temporal.PlainDate) {
  app.get('/finance', () => readFinance(currentDay()));

  app.post('/finance/expenses', async (request, reply) => {
    const input = createExpense.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    const { id, from, expense: item } = input.data;
    const today = currentDay().toString();
    await pool.query(`
      INSERT INTO planner_expense(id,title,emoji,kind,split,uncertain,due_day,every_months,starts_on,remind,created_on)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING
    `, [id, item.title, item.emoji, item.kind, JSON.stringify(item.split), item.uncertain, item.dueDay, item.everyMonths, item.startsOn, item.remind,
      from && from > monthOf(today) ? from + '-01' : today]);
    return reply.code(201).send({ id });
  });

  app.put('/finance/expenses/:id', async (request, reply) => {
    const id = params.safeParse(request.params);
    const input = updateExpense.safeParse(request.body);
    if (!id.success || !input.success) return invalid(reply, input.error);
    const { version, expense: item } = input.data;
    const saved = await transaction(async client => {
      const stored = await freezeExpense(client, id.data.id, currentDay());
      if (!stored || stored.deletedOn || stored.version !== version) return false;
      await client.query(`
        UPDATE planner_expense SET title=$2, emoji=$3, kind=$4, split=$5, uncertain=$6, due_day=$7, every_months=$8, starts_on=$9,
          remind=$10, version=version+1 WHERE id=$1
      `, [id.data.id, item.title, item.emoji, item.kind, JSON.stringify(item.split), item.uncertain, item.dueDay, item.everyMonths, item.startsOn, item.remind]);
      return true;
    });
    return saved ? { id: id.data.id } : conflict(reply);
  });

  app.delete('/finance/expenses/:id', async (request, reply) => {
    const id = params.safeParse(request.params);
    const input = removeExpense.safeParse(request.body);
    if (!id.success || !input.success) return invalid(reply);
    const today = currentDay();
    const removed = await transaction(async client => {
      const stored = await freezeExpense(client, id.data.id, today);
      if (!stored || stored.deletedOn || stored.version !== input.data.version) return false;
      await client.query('DELETE FROM planner_expense_month WHERE expense_id=$1 AND month >= $2', [id.data.id, monthOf(today.toString()) + '-01']);
      await client.query('UPDATE planner_expense SET deleted_on=$2, version=version+1 WHERE id=$1', [id.data.id, today.toString()]);
      return true;
    });
    return removed ? reply.code(204).send() : conflict(reply);
  });

  app.put('/finance/expenses/:id/months/:month', async (request, reply) => {
    const target = planParams.safeParse(request.params);
    const input = monthPlanInput.safeParse(request.body);
    if (!target.success || !input.success) return invalid(reply);
    const { id, month: value } = target.data;
    if (value < monthOf(currentDay().toString())) return reply.code(400).send({ message: 'План прошедшего месяца уже не меняется.' });
    const { rows: [item] } = await pool.query<Expense>(`SELECT ${expenseColumns} FROM planner_expense WHERE id=$1 AND deleted_on IS NULL`, [id]);
    if (!item || !scheduledIn(item, value)) return conflict(reply);
    if (input.data.split === null) await pool.query('DELETE FROM planner_expense_month WHERE expense_id=$1 AND month=$2', [id, value + '-01']);
    else await pool.query(`INSERT INTO planner_expense_month(expense_id,month,split) VALUES ($1,$2,$3)
      ON CONFLICT (expense_id,month) DO UPDATE SET split=EXCLUDED.split`, [id, value + '-01', JSON.stringify(input.data.split)]);
    return { id };
  });

  app.put('/finance/expenses/:id/reserves/:month', async (request, reply) => {
    const target = planParams.safeParse(request.params);
    const input = reserveInput.safeParse(request.body);
    if (!target.success || !input.success) return invalid(reply);
    const { id, month: value } = target.data;
    const { rowCount } = await pool.query(`INSERT INTO planner_expense_reserve(expense_id,month,split)
      SELECT id, $2, $3 FROM planner_expense WHERE id=$1
      ON CONFLICT (expense_id,month) DO UPDATE SET split=EXCLUDED.split`, [id, value + '-01', JSON.stringify(input.data.split)]);
    return rowCount ? { id } : conflict(reply);
  });

  app.put('/finance/salary', async (request, reply) => {
    const input = salaryInput.safeParse(request.body);
    if (!input.success) return invalid(reply);
    const { month: value, scope, amounts } = input.data;
    const current = monthOf(currentDay().toString());
    if (scope === 'all' && value < current) return reply.code(400).send({ message: 'Для прошедшего месяца сумму можно изменить только в нём самом.' });
    await transaction(async client => {
      await client.query('LOCK TABLE planner_salary IN SHARE ROW EXCLUSIVE MODE');
      if (scope === 'all') {
        // Finished months keep the salary they were planned with.
        await client.query(`INSERT INTO planner_salary_month(month,payday,amount)
          SELECT m, payday, amount FROM planner_salary CROSS JOIN generate_series($1::date::timestamp, $2::date - interval '1 month', '1 month') m
          ON CONFLICT DO NOTHING`, [addMonths(current, -history) + '-01', current + '-01']);
        await client.query('DELETE FROM planner_salary_month WHERE month >= $1', [value + '-01']);
        await client.query('DELETE FROM planner_salary');
      }
      for (const { day, amount } of amounts) {
        if (scope === 'all') await client.query('INSERT INTO planner_salary(payday,amount) VALUES ($1,$2)', [day, amount]);
        else await client.query(`INSERT INTO planner_salary_month(month,payday,amount) VALUES ($1,$2,$3)
          ON CONFLICT (month,payday) DO UPDATE SET amount=EXCLUDED.amount`, [value + '-01', day, amount]);
      }
    });
    return { month: value };
  });

  app.post('/finance/payments', async (request, reply) => {
    const input = paymentInput.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    if (input.data.date > currentDay().toString()) return reply.code(400).send({ message: 'Эта дата ещё не наступила.' });
    await addPayment(input.data);
    return reply.code(201).send({ id: input.data.id });
  });
  app.delete('/finance/payments/:id', async (request, reply) => {
    const id = params.safeParse(request.params);
    if (!id.success) return invalid(reply);
    await pool.query('DELETE FROM planner_payment WHERE id=$1', [id.data.id]);
    return reply.code(204).send();
  });

  app.post('/finance/incomes', async (request, reply) => {
    const input = incomeInput.safeParse(request.body);
    if (!input.success) return invalid(reply);
    const { id, title, date, amount, vacation } = input.data;
    await pool.query('INSERT INTO planner_income(id,title,received_on,amount,vacation) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING',
      [id, title, date, amount, vacation]);
    return reply.code(201).send({ id });
  });
  app.delete('/finance/incomes/:id', async (request, reply) => {
    const id = params.safeParse(request.params);
    if (!id.success) return invalid(reply);
    await pool.query('DELETE FROM planner_income WHERE id=$1', [id.data.id]);
    return reply.code(204).send();
  });
}
