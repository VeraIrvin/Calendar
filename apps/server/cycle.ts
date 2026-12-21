import type { FastifyInstance } from 'fastify';
import type { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day } from '../../packages/domain/calendar.js';
import { cycleBands } from '../../packages/domain/cycle.js';
import type { CycleRange } from '../../packages/domain/cycle.js';
import { goalYear } from '../../packages/domain/goals.js';
import { pool } from './db.js';

const yearQuery = z.object({ year: z.string().regex(/^\d{4}$/).transform(Number).pipe(goalYear) }).strict();
const dateParam = z.object({ date: day.refine(date => goalYear.safeParse(Number(date.slice(0, 4))).success) });
const markInput = z.object({ marked: z.boolean() }).strict();

export async function readCycle(first: string, last: string, current: Temporal.PlainDate, includeHistory = false) {
  const { rows } = await pool.query<{ date: string }>(`
    SELECT to_char(recorded_on, 'YYYY-MM-DD') AS date FROM planner_cycle_day
    WHERE recorded_on <= $1 ORDER BY recorded_on
  `, [current.toString()]);
  const history = includeHistory ? (await pool.query<CycleRange>(`
    SELECT to_char(starts_on, 'YYYY-MM-DD') AS date,
      to_char(least(ends_on, $1), 'YYYY-MM-DD') AS "endDate"
    FROM planner_cycle_ovulation_history WHERE starts_on <= $1 ORDER BY starts_on
  `, [current.toString()])).rows : undefined;
  return cycleBands(rows.map(row => row.date), current, history).filter(band => band.date <= last && band.endDate >= first);
}

export async function registerCycle(app: FastifyInstance, currentDay: () => Temporal.PlainDate) {
  app.get('/cycle', async (request, reply) => {
    const query = yearQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: 'Выбери год.' });
    return { bands: await readCycle(query.data.year + '-01-01', query.data.year + '-12-31', currentDay(), true) };
  });

  app.put('/cycle/:date', async (request, reply) => {
    const params = dateParam.safeParse(request.params);
    const input = markInput.safeParse(request.body);
    if (!params.success || !input.success || params.data.date > currentDay().toString()) {
      return reply.code(400).send({ message: 'Выбери сегодняшний или прошедший день.' });
    }
    if (input.data.marked) await pool.query('INSERT INTO planner_cycle_day(recorded_on) VALUES ($1) ON CONFLICT DO NOTHING', [params.data.date]);
    else await pool.query('DELETE FROM planner_cycle_day WHERE recorded_on=$1', [params.data.date]);
    return reply.code(204).send();
  });
}
