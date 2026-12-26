import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day } from '../../packages/domain/calendar.js';
import type { SleepNight } from '../../packages/domain/sleep.js';
import { pool } from './db.js';

const hours = z.number().min(0).max(24).default(0);
// The offset is dropped on purpose: a night is shown by the clock of the place where it was slept.
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4}$/)
  .refine(value => day.safeParse(value.slice(0, 10)).success).transform(value => value.slice(0, 19));

/** Nightly totals from Health Auto Export with "Summarize Data" on. */
export const sleepMetric = z.object({
  name: z.literal('sleep_analysis'), units: z.literal('hr'),
  data: z.array(z.object({
    date: localTime, sleepStart: localTime, sleepEnd: localTime,
    totalSleep: hours, asleep: hours, core: hours, deep: hours, rem: hours, awake: hours,
  })).max(366),
});

const minutes = (value: number) => Math.round(value * 60);

export async function saveSleep(client: PoolClient, { data }: z.infer<typeof sleepMetric>, received: Temporal.Instant) {
  let saved = 0;
  for (const night of data) {
    const asleep = minutes(night.totalSleep || night.asleep + night.core + night.deep + night.rem);
    if (!asleep) continue;
    // The next day's export can cut a night at midnight, so a shorter version never replaces a longer one.
    const { rowCount } = await client.query(`
      INSERT INTO planner_sleep(day, asleep, core, deep, rem, awake, started_at, ended_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (day) DO UPDATE SET asleep=EXCLUDED.asleep, core=EXCLUDED.core, deep=EXCLUDED.deep, rem=EXCLUDED.rem,
        awake=EXCLUDED.awake, started_at=EXCLUDED.started_at, ended_at=EXCLUDED.ended_at, updated_at=EXCLUDED.updated_at
      WHERE planner_sleep.asleep <= EXCLUDED.asleep
    `, [night.date.slice(0, 10), asleep, minutes(night.core), minutes(night.deep), minutes(night.rem), minutes(night.awake),
      night.sleepStart, night.sleepEnd, received.toString()]);
    saved += rowCount ?? 0;
  }
  return saved;
}

export async function registerSleep(app: FastifyInstance, currentDay: () => Temporal.PlainDate) {
  app.get('/sleep', async () => {
    const { rows } = await pool.query<SleepNight>(`
      SELECT to_char(day,'YYYY-MM-DD') AS date, asleep, core, deep, rem, awake,
        to_char(started_at,'HH24:MI') AS start, to_char(ended_at,'HH24:MI') AS "end"
      FROM planner_sleep WHERE day > $1::date - 366 ORDER BY day
    `, [currentDay().toString()]);
    return { nights: rows };
  });
}
