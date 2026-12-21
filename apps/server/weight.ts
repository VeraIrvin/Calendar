import type { FastifyInstance } from 'fastify';
import type { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { goalYear } from '../../packages/domain/goals.js';
import { pool } from './db.js';

const yearQuery = z.object({ year: z.string().regex(/^\d{4}$/).transform(Number).pipe(goalYear) }).strict();

type WeightDay = { date: string; kilograms: number };

export async function registerWeight(app: FastifyInstance, currentDay: () => Temporal.PlainDate) {
  app.get('/weight', async (request, reply) => {
    const query = yearQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: 'Выбери год.' });
    const first = query.data.year + '-01-01';
    const last = query.data.year + '-12-31';
    const today = currentDay().toString();
    const { rows } = await pool.query<WeightDay>(`
      SELECT to_char(recorded_on, 'YYYY-MM-DD') AS date, min(kilograms)::float8 AS kilograms
      FROM planner_weight_measurement
      WHERE recorded_on BETWEEN $1::date AND least($2::date, $3::date) OR recorded_on = $3::date
      GROUP BY recorded_on ORDER BY recorded_on
    `, [first, last, today]);
    return {
      today: { date: today, kilograms: rows.find(row => row.date === today)?.kilograms ?? null },
      days: rows.filter(row => row.date >= first && row.date <= last),
    };
  });
}
