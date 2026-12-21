import type { FastifyInstance } from 'fastify';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { zone } from '../../packages/domain/calendar.js';
import { goalYear } from '../../packages/domain/goals.js';
import { pool } from './db.js';

const yearQuery = z.object({ year: z.string().regex(/^\d{4}$/).transform(Number).pipe(goalYear) }).strict();
const measurement = z.object({
  kilograms: z.number().min(0.01).max(9999.99).multipleOf(0.01),
  measuredAt: z.iso.datetime({ offset: true }),
}).strict();
const version = z.object({ version: z.number().int().min(1).max(2_147_483_647) }).strict();
const editInput = measurement.extend(version.shape);
const params = z.object({ id: z.uuid() });

type WeightDay = { date: string; kilograms: number };
type Clock = () => Temporal.Instant;

function measuredTime(input: string, now: Clock) {
  const instant = Temporal.Instant.from(input);
  const date = instant.toZonedDateTimeISO(zone).toPlainDate();
  if (!goalYear.safeParse(date.year).success || Temporal.Instant.compare(instant, now().add({ minutes: 5 })) > 0) return null;
  return { date: date.toString(), time: instant.toString({ smallestUnit: 'millisecond' }) };
}

export async function registerWeight(app: FastifyInstance, now: Clock) {
  app.get('/weight', async (request, reply) => {
    const query = yearQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: 'Выбери год.' });
    const first = query.data.year + '-01-01';
    const last = query.data.year + '-12-31';
    const today = now().toZonedDateTimeISO(zone).toPlainDate().toString();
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

  app.get('/weight/measurements', async (request, reply) => {
    const query = yearQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: 'Выбери год.' });
    const { year } = query.data;
    const { rows } = await pool.query(`
      SELECT id, measured_at AS "measuredAt", kilograms::float8 AS kilograms, source, version
      FROM planner_weight_measurement WHERE recorded_on BETWEEN $1::date AND $2::date
      ORDER BY measured_at DESC, id DESC
    `, [year + '-01-01', year + '-12-31']);
    return { measurements: rows };
  });

  app.post('/weight/measurements', async (request, reply) => {
    const input = measurement.safeParse(request.body);
    const time = input.success && measuredTime(input.data.measuredAt, now);
    if (!input.success || !time) return reply.code(400).send({ message: 'Проверь вес и время измерения.' });
    await pool.query(`
      INSERT INTO planner_weight_measurement(recorded_on,measured_at,kilograms,source) VALUES ($1,$2,$3,'manual')
    `, [time.date, time.time, input.data.kilograms]);
    return reply.code(201).send({ date: time.date });
  });

  app.put('/weight/measurements/:id', async (request, reply) => {
    const id = params.safeParse(request.params);
    const input = editInput.safeParse(request.body);
    const time = input.success && measuredTime(input.data.measuredAt, now);
    if (!input.success || !id.success || !time) return reply.code(400).send({ message: 'Проверь вес и время измерения.' });
    const { rowCount } = await pool.query(`
      UPDATE planner_weight_measurement SET recorded_on=$3, measured_at=$4, kilograms=$5, version=version+1
      WHERE id=$1 AND version=$2
    `, [id.data.id, input.data.version, time.date, time.time, input.data.kilograms]);
    return rowCount ? { date: time.date } : reply.code(409).send({ message: 'Замер уже изменён. Обнови историю.' });
  });

  app.delete('/weight/measurements/:id', async (request, reply) => {
    const id = params.safeParse(request.params);
    const input = version.safeParse(request.body);
    if (!id.success || !input.success) return reply.code(400).send({ message: 'Проверь измерение.' });
    const { rowCount } = await pool.query('DELETE FROM planner_weight_measurement WHERE id=$1 AND version=$2',
      [id.data.id, input.data.version]);
    return rowCount ? reply.code(204).send() : reply.code(409).send({ message: 'Замер уже изменён. Обнови историю.' });
  });
}
