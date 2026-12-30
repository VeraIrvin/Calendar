import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day } from '../../packages/domain/calendar.js';
import type { PulseDay, SleepNight } from '../../packages/domain/health.js';
import { pool } from './db.js';
import type { Night } from './health-sleep.js';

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

const units = z.enum(['count/min', 'bpm']);
const beats = z.number().min(20).max(300).transform(Math.round);
export const pulseMetric = z.object({
  name: z.literal('heart_rate'), units, data: z.array(z.object({ date: localTime, Min: beats, Avg: beats, Max: beats })).max(366),
});
export const restingMetric = z.object({
  name: z.literal('resting_heart_rate'), units, data: z.array(z.object({ date: localTime, qty: beats })).max(366),
});

const minutes = (value: number) => Math.round(value * 60);

export async function saveNight(client: PoolClient, night: Night, received: Temporal.Instant) {
  // The next day's export can cut a night at midnight, so a shorter version never replaces a longer one.
  const { rowCount } = await client.query(`
    INSERT INTO planner_sleep(day, asleep, core, deep, rem, awake, started_at, ended_at, updated_at, naps)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (day) DO UPDATE SET asleep=EXCLUDED.asleep, core=EXCLUDED.core, deep=EXCLUDED.deep, rem=EXCLUDED.rem,
      awake=EXCLUDED.awake, started_at=EXCLUDED.started_at, ended_at=EXCLUDED.ended_at, updated_at=EXCLUDED.updated_at, naps=EXCLUDED.naps
    WHERE planner_sleep.asleep <= EXCLUDED.asleep
  `, [night.day, night.asleep, night.core, night.deep, night.rem, night.awake, night.startedAt, night.endedAt, received.toString(),
    JSON.stringify(night.naps ?? [])]);
  return rowCount ?? 0;
}

export async function saveSleep(client: PoolClient, { data }: z.infer<typeof sleepMetric>, received: Temporal.Instant) {
  let saved = 0;
  for (const night of data) {
    const asleep = minutes(night.totalSleep || night.asleep + night.core + night.deep + night.rem);
    if (!asleep) continue;
    saved += await saveNight(client, {
      day: night.date.slice(0, 10), asleep, core: minutes(night.core), deep: minutes(night.deep), rem: minutes(night.rem),
      awake: minutes(night.awake), startedAt: night.sleepStart, endedAt: night.sleepEnd,
    }, received);
  }
  return saved;
}

export async function savePulse(client: PoolClient, { data }: z.infer<typeof pulseMetric>, received: Temporal.Instant) {
  for (const item of data) {
    await client.query(`
      INSERT INTO planner_pulse(day, low, average, high, updated_at) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (day) DO UPDATE SET low=EXCLUDED.low, average=EXCLUDED.average, high=EXCLUDED.high, updated_at=EXCLUDED.updated_at
    `, [item.date.slice(0, 10), item.Min, item.Avg, item.Max, received.toString()]);
  }
  return data.length;
}

export async function saveResting(client: PoolClient, { data }: z.infer<typeof restingMetric>, received: Temporal.Instant) {
  for (const item of data) {
    await client.query(`
      INSERT INTO planner_pulse(day, resting, updated_at) VALUES ($1,$2,$3)
      ON CONFLICT (day) DO UPDATE SET resting=EXCLUDED.resting, updated_at=EXCLUDED.updated_at
    `, [item.date.slice(0, 10), item.qty, received.toString()]);
  }
  return data.length;
}

export async function registerHealthDays(app: FastifyInstance, currentDay: () => Temporal.PlainDate) {
  app.get('/health', async () => {
    const today = currentDay().toString();
    const { rows: nights } = await pool.query<SleepNight>(`
      SELECT to_char(day,'YYYY-MM-DD') AS date, asleep, core, deep, rem, awake,
        to_char(started_at,'HH24:MI') AS start, to_char(ended_at,'HH24:MI') AS "end", naps
      FROM planner_sleep WHERE day > $1::date - 366 ORDER BY day
    `, [today]);
    const { rows: pulse } = await pool.query<PulseDay>(`
      SELECT to_char(day,'YYYY-MM-DD') AS date, resting, low, average, high
      FROM planner_pulse WHERE day > $1::date - 366 ORDER BY day
    `, [today]);
    return { nights, pulse };
  });
}
