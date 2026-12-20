import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { asInstant, day, durationMinutes, endAfter, markerInput, seriesInput, timedInput, weekdaysInput, weekIntervalInput } from '../../packages/domain/calendar.js';
import type { Color, Entry, EventInput, Intensity } from '../../packages/domain/calendar.js';
import { pool, transaction } from './db.js';

type Series = { id: string; version: number; color: Color; intensity: Intensity; emoji: string | null };
type Schedule = { date: string; weekdays: number[]; weekInterval: number };
type Rule = Series & Schedule & { until: string | null; time: string; minutes: number; title: string; notes: string };
type Exception = Series & Pick<Schedule, 'weekdays' | 'weekInterval'> & {
  original: string; date: string | null; endDate: string; startTime: string; endTime: string; title: string; notes: string;
};
const version = z.number().int().positive();
const id = z.object({ id: z.uuid() });
const occurrence = id.extend({ date: day });
const scope = z.enum(['single', 'following']);
const create = seriesInput.extend({ id: z.uuid() });
const marker = markerInput.extend({ version });
const occurrenceEdit = z.object({ version, event: timedInput, marker: markerInput.optional() }).strict();
const edit = z.discriminatedUnion('scope', [
  occurrenceEdit.extend({ scope: z.literal('single') }),
  occurrenceEdit.extend({ scope: z.literal('following'), weekdays: weekdaysInput, weekInterval: weekIntervalInput.optional() }),
]);
const remove = z.object({ version, scope }).strict();
const invalid = (reply: FastifyReply) => reply.code(400).send({ message: 'Проверь данные серии и попробуй снова.' });
const conflict = (reply: FastifyReply) => reply.code(409).send({ message: 'Серия уже изменилась. Открой запись заново.' });

function common(series: Series & Pick<Schedule, 'weekdays' | 'weekInterval'>, originalDate: string) {
  return {
    id: `${series.id}:${originalDate}`, version: series.version, kind: 'timed' as const, color: series.color, intensity: series.intensity,
    series: { id: series.id, originalDate, weekdays: series.weekdays, weekInterval: series.weekInterval, emoji: series.emoji },
  };
}

function scheduled(rule: Schedule, date: Temporal.PlainDate) {
  if (!rule.weekdays.includes(date.dayOfWeek)) return false;
  if (rule.weekInterval === 1) return true;
  const start = Temporal.PlainDate.from(rule.date);
  const monday = start.subtract({ days: start.dayOfWeek - 1 });
  const weeks = Math.floor(monday.until(date).days / 7);
  return weeks % rule.weekInterval === 0;
}

export async function expandSeries(client: PoolClient, first: string, last: string): Promise<Entry[]> {
  const beginning = Temporal.PlainDate.from(first).subtract({ days: 1 });
  const { rows: rules } = await client.query<Rule>(`
    WITH windows AS (
      SELECT *, lead(starts_on) OVER (PARTITION BY series_id ORDER BY starts_on) AS next_on
      FROM planner_series_rule
    )
    SELECT s.id, s.version, s.color, s.intensity, s.emoji,
      to_char(r.starts_on, 'YYYY-MM-DD') AS date,
      to_char(least(s.stops_on, r.next_on), 'YYYY-MM-DD') AS until,
      r.weekdays, r.week_interval AS "weekInterval", left(r.starts_at::text, 5) AS time, r.minutes, r.title, r.notes
    FROM windows r JOIN planner_series s ON s.id = r.series_id
    WHERE r.starts_on <= $2::date
      AND (least(s.stops_on, r.next_on) IS NULL OR least(s.stops_on, r.next_on) > $1::date)
  `, [beginning.toString(), last]);
  const { rows: exceptions } = await client.query<Exception>(`
    SELECT s.id, s.version, s.color, s.intensity, s.emoji, r.weekdays, r.week_interval AS "weekInterval", e.title, e.notes,
      to_char(e.original_on, 'YYYY-MM-DD') AS original,
      to_char(e.starts_on, 'YYYY-MM-DD') AS date,
      to_char(e.ends_on, 'YYYY-MM-DD') AS "endDate",
      to_char(e.starts_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "startTime",
      to_char(e.ends_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "endTime"
    FROM planner_series_exception e JOIN planner_series s ON s.id = e.series_id
    JOIN LATERAL (
      SELECT weekdays, week_interval FROM planner_series_rule
      WHERE series_id = s.id AND starts_on <= e.original_on
      ORDER BY starts_on DESC LIMIT 1
    ) r ON true
    WHERE (s.stops_on IS NULL OR e.original_on < s.stops_on)
      AND (e.original_on BETWEEN $1::date AND $2::date
        OR daterange(e.starts_on, e.ends_on, '[]') && daterange($3::date, $2::date, '[]') AND e.starts_on IS NOT NULL)
  `, [beginning.toString(), last, first]);

  const overridden = new Set(exceptions.map(entry => `${entry.id}:${entry.original}`));
  const result: Entry[] = [];
  for (let date = beginning; date.toString() <= last; date = date.add({ days: 1 })) {
    const key = date.toString();
    for (const rule of rules) {
      if (key < rule.date || (rule.until && key >= rule.until) || !scheduled(rule, date)
        || overridden.has(`${rule.id}:${key}`)) continue;
      const end = endAfter(key, rule.time, rule.minutes);
      if (end.endDate < first || (end.endDate === first && end.endTime === '00:00')) continue;
      result.push({ ...common(rule, key), date: key, startTime: rule.time,
        ...end, title: rule.title, notes: rule.notes });
    }
  }
  for (const item of exceptions) {
    if (!item.date || item.date > last || item.endDate < first ||
      (item.endDate === first && item.endTime === '00:00')) continue;
    result.push({ ...common(item, item.original), date: item.date, endDate: item.endDate,
      startTime: item.startTime, endTime: item.endTime, title: item.title, notes: item.notes });
  }
  return result;
}

async function insertRule(client: PoolClient, seriesId: string, schedule: Schedule, event: EventInput) {
  await client.query(`
    INSERT INTO planner_series_rule(series_id, starts_on, weekdays, starts_at, minutes, title, notes, week_interval)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (series_id, starts_on) DO UPDATE SET weekdays=EXCLUDED.weekdays, starts_at=EXCLUDED.starts_at,
      minutes=EXCLUDED.minutes, title=EXCLUDED.title, notes=EXCLUDED.notes, week_interval=EXCLUDED.week_interval
  `, [seriesId, schedule.date, schedule.weekdays, event.startTime, durationMinutes(event), event.title, event.notes ?? '', schedule.weekInterval]);
}

async function writeException(client: PoolClient, seriesId: string, original: string, event?: EventInput) {
  const end = event?.endDate ?? event?.date;
  await client.query(`
    INSERT INTO planner_series_exception(series_id, original_on, starts_on, ends_on, starts_at, ends_at, title, notes)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (series_id, original_on) DO UPDATE SET starts_on=EXCLUDED.starts_on, ends_on=EXCLUDED.ends_on,
      starts_at=EXCLUDED.starts_at, ends_at=EXCLUDED.ends_at, title=EXCLUDED.title, notes=EXCLUDED.notes
  `, [seriesId, original, event?.date ?? null, end ?? null,
    event ? asInstant(event.date, event.startTime!) : null,
    event ? asInstant(end!, event.endTime!) : null, event?.title ?? null, event?.notes ?? null]);
}

async function mutateOccurrence(seriesId: string, date: string, expected: number, mutate: (client: PoolClient, rule: Schedule) => Promise<void>) {
  return transaction(async client => {
    const { rows } = await client.query<{ version: number; open: boolean }>(
      'SELECT version, (stops_on IS NULL OR stops_on > $2::date) AS open FROM planner_series WHERE id=$1 FOR UPDATE',
      [seriesId, date]);
    if (rows[0]?.version !== expected || !rows[0].open) return false;
    const { rows: [rule] } = await client.query<Schedule>(`
      SELECT weekdays, week_interval AS "weekInterval", to_char(starts_on, 'YYYY-MM-DD') AS date
      FROM planner_series_rule WHERE series_id=$1 AND starts_on <= $2::date
      ORDER BY starts_on DESC LIMIT 1
    `, [seriesId, date]);
    const { rows: overrides } = await client.query<{ exists: boolean }>(`
      SELECT starts_on IS NOT NULL AS exists FROM planner_series_exception WHERE series_id=$1 AND original_on=$2::date
    `, [seriesId, date]);
    if (!rule || !(overrides[0]?.exists ?? scheduled(rule, Temporal.PlainDate.from(date)))) return false;
    await mutate(client, rule);
    await client.query('UPDATE planner_series SET version=version+1 WHERE id=$1', [seriesId]);
    return true;
  });
}

export async function registerSeries(calendar: FastifyInstance) {
  calendar.post('/series', async (request, reply) => {
    const input = create.safeParse(request.body);
    if (!input.success) return invalid(reply);
    const created = await transaction(async client => {
      const { id: seriesId, event, weekdays, weekInterval, marker: display } = input.data;
      const { rowCount } = await client.query(
        "INSERT INTO planner_series(id, color, emoji, intensity) VALUES ($1,$2,$3,coalesce($4,'normal')) ON CONFLICT (id) DO NOTHING",
        [seriesId, display.color, display.emoji, display.intensity ?? null]);
      if (rowCount) await insertRule(client, seriesId, { date: event.date, weekdays, weekInterval }, event);
      return rowCount;
    });
    return reply.code(created ? 201 : 200).send({ id: input.data.id });
  });

  calendar.patch('/series/:id/marker', async (request, reply) => {
    const params = id.safeParse(request.params);
    const input = marker.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { rowCount } = await pool.query(`
      UPDATE planner_series SET emoji=$3, color=$4, intensity=coalesce($5,intensity), version=version+1 WHERE id=$1 AND version=$2
    `, [params.data.id, input.data.version, input.data.emoji, input.data.color, input.data.intensity ?? null]);
    return rowCount ? reply.code(204).send() : conflict(reply);
  });

  calendar.delete('/series/:id', async (request, reply) => {
    const params = id.safeParse(request.params);
    const input = z.object({ version }).strict().safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { rowCount } = await pool.query('DELETE FROM planner_series WHERE id=$1 AND version=$2', [params.data.id, input.data.version]);
    return rowCount ? reply.code(204).send() : conflict(reply);
  });

  calendar.put('/series/:id/occurrences/:date', async (request, reply) => {
    const params = occurrence.safeParse(request.params);
    const input = edit.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { id: seriesId, date } = params.data;
    const change = input.data;
    if (change.scope === 'following' && change.event.date !== date) return invalid(reply);
    const updated = await mutateOccurrence(seriesId, date, change.version, async (client, rule) => {
      if (change.scope === 'single') await writeException(client, seriesId, date, change.event);
      else {
        await client.query('DELETE FROM planner_series_rule WHERE series_id=$1 AND starts_on > $2', [seriesId, date]);
        await insertRule(client, seriesId, { date, weekdays: change.weekdays, weekInterval: change.weekInterval ?? rule.weekInterval }, change.event);
      }
      if (change.marker) {
        await client.query('UPDATE planner_series SET color=$2, emoji=$3, intensity=coalesce($4,intensity) WHERE id=$1',
          [seriesId, change.marker.color, change.marker.emoji, change.marker.intensity ?? null]);
      }
    });
    return updated ? reply.code(204).send() : conflict(reply);
  });

  calendar.delete('/series/:id/occurrences/:date', async (request, reply) => {
    const params = occurrence.safeParse(request.params);
    const input = remove.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { id: seriesId, date } = params.data;
    const updated = await mutateOccurrence(seriesId, date, input.data.version, async client => {
      if (input.data.scope === 'single') return writeException(client, seriesId, date);
      await client.query('UPDATE planner_series SET stops_on=$2 WHERE id=$1', [seriesId, date]);
    });
    return updated ? reply.code(204).send() : conflict(reply);
  });
}
