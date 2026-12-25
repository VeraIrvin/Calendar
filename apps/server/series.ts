import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { asInstant, day, durationMinutes, endAfter, markerInput, nameOrEmojiMessage, recurrenceInput, seriesEventInput, seriesInput } from '../../packages/domain/calendar.js';
import type { Color, Entry, EventInput, Intensity } from '../../packages/domain/calendar.js';
import { calendarWrite, transaction } from './db.js';

type Series = { id: string; version: number; color: Color; intensity: Intensity; emoji: string | null };
type Schedule = { date: string; weekdays: number[] | null; weekInterval: number; monthDays: number[] | null; weekendToFriday: boolean };
type Rule = Series & Schedule & { until: string | null; time: string | null; minutes: number; title: string; notes: string };
type Exception = Series & Omit<Schedule, 'date'> & {
  original: string; date: string | null; endDate: string; startTime: string | null; endTime: string | null; title: string; notes: string;
};
const version = z.number().int().positive();
const id = z.object({ id: z.uuid() });
const occurrence = id.extend({ date: day });
const scope = z.enum(['single', 'following']);
const create = seriesInput.safeExtend({ id: z.uuid() });
const marker = markerInput.extend({ version });
const occurrenceEdit = z.object({ version, event: seriesEventInput, marker: markerInput.optional() }).strict();
const edit = z.discriminatedUnion('scope', [
  occurrenceEdit.extend({ scope: z.literal('single') }),
  recurrenceInput.safeExtend({ ...occurrenceEdit.shape, scope: z.literal('following') }),
]);
const remove = z.object({ version, scope }).strict();
const invalid = (reply: FastifyReply, message = 'Проверь данные серии и попробуй снова.') => reply.code(400).send({ message });
const conflict = (reply: FastifyReply) => reply.code(409).send({ message: 'Серия уже изменилась. Открой запись заново.' });
class MissingSeriesEmoji extends Error {}

function common(series: Series & Omit<Schedule, 'date'>, originalDate: string) {
  return {
    id: `${series.id}:${originalDate}`, version: series.version, color: series.color, intensity: series.intensity,
    series: { id: series.id, originalDate, weekdays: series.weekdays ?? [], weekInterval: series.weekInterval,
      monthDays: series.monthDays ?? undefined, weekendToFriday: series.weekendToFriday || undefined, emoji: series.emoji },
  };
}

function scheduled(rule: Schedule, date: Temporal.PlainDate) {
  if (rule.monthDays) return rule.monthDays.includes(date.day);
  if (!rule.weekdays?.includes(date.dayOfWeek)) return false;
  if (rule.weekInterval === 1) return true;
  const start = Temporal.PlainDate.from(rule.date);
  const monday = start.subtract({ days: start.dayOfWeek - 1 });
  const weeks = Math.floor(monday.until(date).days / 7);
  return weeks % rule.weekInterval === 0;
}

export async function expandSeries(client: PoolClient, first: string, last: string): Promise<Entry[]> {
  const beginning = Temporal.PlainDate.from(first).subtract({ days: 1 });
  // Sunday can appear as early as the preceding Friday. Keep overrides keyed to the selected date.
  const lastOriginal = Temporal.PlainDate.from(last).add({ days: 2 }).toString();
  const { rows: rules } = await client.query<Rule>(`
    WITH windows AS (
      SELECT *, lead(starts_on) OVER (PARTITION BY series_id ORDER BY starts_on) AS next_on
      FROM planner_series_rule
    )
    SELECT s.id, s.version, s.color, s.intensity, s.emoji,
      to_char(r.starts_on, 'YYYY-MM-DD') AS date,
      to_char(least(s.stops_on, r.next_on), 'YYYY-MM-DD') AS until,
      r.weekdays, r.week_interval AS "weekInterval", r.month_days AS "monthDays", r.weekend_to_friday AS "weekendToFriday",
      left(r.starts_at::text, 5) AS time, r.minutes, r.title, r.notes
    FROM windows r JOIN planner_series s ON s.id = r.series_id
    WHERE r.starts_on <= $2::date
      AND (least(s.stops_on, r.next_on) IS NULL OR least(s.stops_on, r.next_on) > $1::date)
  `, [beginning.toString(), lastOriginal]);
  const { rows: exceptions } = await client.query<Exception>(`
    SELECT s.id, s.version, s.color, s.intensity, s.emoji, r.weekdays, r.week_interval AS "weekInterval",
      r.month_days AS "monthDays", r.weekend_to_friday AS "weekendToFriday", e.title, e.notes,
      to_char(e.original_on, 'YYYY-MM-DD') AS original,
      to_char(e.starts_on, 'YYYY-MM-DD') AS date,
      to_char(e.ends_on, 'YYYY-MM-DD') AS "endDate",
      to_char(e.starts_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "startTime",
      to_char(e.ends_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "endTime"
    FROM planner_series_exception e JOIN planner_series s ON s.id = e.series_id
    JOIN LATERAL (
      SELECT weekdays, week_interval, month_days, weekend_to_friday FROM planner_series_rule
      WHERE series_id = s.id AND starts_on <= e.original_on
      ORDER BY starts_on DESC LIMIT 1
    ) r ON true
    WHERE (s.stops_on IS NULL OR e.original_on < s.stops_on)
      AND (e.original_on BETWEEN $1::date AND $2::date
        OR daterange(e.starts_on, e.ends_on, '[]') && daterange($3::date, $4::date, '[]') AND e.starts_on IS NOT NULL)
  `, [beginning.toString(), lastOriginal, first, last]);

  const overridden = new Set(exceptions.map(entry => `${entry.id}:${entry.original}`));
  const result: Entry[] = [];
  for (let date = beginning; date.toString() <= lastOriginal; date = date.add({ days: 1 })) {
    const key = date.toString();
    for (const rule of rules) {
      if (key < rule.date || (rule.until && key >= rule.until) || !scheduled(rule, date)
        || overridden.has(`${rule.id}:${key}`)) continue;
      const displayed = rule.weekendToFriday && date.dayOfWeek >= 6 ? date.subtract({ days: date.dayOfWeek - 5 }) : date;
      const actual = displayed.toString();
      if (actual > last) continue;
      if (rule.time === null) {
        if (actual >= first) result.push({ ...common(rule, key), kind: 'note', date: actual, endDate: actual,
          title: rule.title, notes: rule.notes });
        continue;
      }
      const end = endAfter(actual, rule.time, rule.minutes);
      if (end.endDate < first || (end.endDate === first && end.endTime === '00:00')) continue;
      result.push({ ...common(rule, key), kind: 'timed', date: actual, startTime: rule.time,
        ...end, title: rule.title, notes: rule.notes });
    }
  }
  for (const item of exceptions) {
    if (!item.date || item.date > last || item.endDate < first ||
      (item.endDate === first && item.endTime === '00:00')) continue;
    result.push({ ...common(item, item.original), kind: item.startTime ? 'timed' : 'note', date: item.date, endDate: item.endDate,
      startTime: item.startTime ?? undefined, endTime: item.endTime ?? undefined, title: item.title, notes: item.notes });
  }
  return result;
}

async function insertRule(client: PoolClient, seriesId: string, schedule: Schedule, event: EventInput) {
  await client.query(`
    INSERT INTO planner_series_rule(series_id, starts_on, weekdays, starts_at, minutes, title, notes, week_interval, month_days, weekend_to_friday)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (series_id, starts_on) DO UPDATE SET weekdays=EXCLUDED.weekdays, starts_at=EXCLUDED.starts_at,
      minutes=EXCLUDED.minutes, title=EXCLUDED.title, notes=EXCLUDED.notes, week_interval=EXCLUDED.week_interval,
      month_days=EXCLUDED.month_days, weekend_to_friday=EXCLUDED.weekend_to_friday
  `, [seriesId, schedule.date, schedule.weekdays, event.startTime ?? null, durationMinutes(event), event.title,
    event.notes ?? '', schedule.weekInterval, schedule.monthDays, schedule.weekendToFriday]);
}

async function writeException(client: PoolClient, seriesId: string, original: string, event?: EventInput) {
  const end = event?.endDate ?? event?.date;
  await client.query(`
    INSERT INTO planner_series_exception(series_id, original_on, starts_on, ends_on, starts_at, ends_at, title, notes)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (series_id, original_on) DO UPDATE SET starts_on=EXCLUDED.starts_on, ends_on=EXCLUDED.ends_on,
      starts_at=EXCLUDED.starts_at, ends_at=EXCLUDED.ends_at, title=EXCLUDED.title, notes=EXCLUDED.notes
  `, [seriesId, original, event?.date ?? null, end ?? null,
    event?.kind === 'timed' ? asInstant(event.date, event.startTime!) : null,
    event?.kind === 'timed' ? asInstant(end!, event.endTime!) : null, event?.title ?? null, event?.notes ?? null]);
}

async function writeMarker(client: PoolClient, seriesId: string, display: z.infer<typeof markerInput>, versionBump = 0) {
  if (!display.emoji) {
    const { rows: [result] } = await client.query<{ nameless: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM planner_series_rule WHERE series_id=$1 AND title=''
        UNION ALL
        SELECT 1 FROM planner_series_exception WHERE series_id=$1 AND title=''
      ) AS nameless
    `, [seriesId]);
    if (result.nameless) throw new MissingSeriesEmoji();
  }
  await client.query(`
    UPDATE planner_series SET color=$2, emoji=$3, intensity=coalesce($4,intensity), version=version+$5 WHERE id=$1
  `, [seriesId, display.color, display.emoji, display.intensity ?? null, versionBump]);
}

async function mutateOccurrence(seriesId: string, date: string, expected: number, mutate: (client: PoolClient, rule: Schedule, emoji: string | null) => Promise<void>) {
  return calendarWrite(async client => {
    const { rows } = await client.query<{ version: number; open: boolean; emoji: string | null }>(
      'SELECT version, emoji, (stops_on IS NULL OR stops_on > $2::date) AS open FROM planner_series WHERE id=$1 FOR UPDATE',
      [seriesId, date]);
    if (rows[0]?.version !== expected || !rows[0].open) return false;
    const { rows: [rule] } = await client.query<Schedule>(`
      SELECT weekdays, week_interval AS "weekInterval", month_days AS "monthDays", weekend_to_friday AS "weekendToFriday",
        to_char(starts_on, 'YYYY-MM-DD') AS date
      FROM planner_series_rule WHERE series_id=$1 AND starts_on <= $2::date
      ORDER BY starts_on DESC LIMIT 1
    `, [seriesId, date]);
    const { rows: overrides } = await client.query<{ exists: boolean }>(`
      SELECT starts_on IS NOT NULL AS exists FROM planner_series_exception WHERE series_id=$1 AND original_on=$2::date
    `, [seriesId, date]);
    if (!rule || !(overrides[0]?.exists ?? scheduled(rule, Temporal.PlainDate.from(date)))) return false;
    await mutate(client, rule, rows[0].emoji);
    await client.query('UPDATE planner_series SET version=version+1 WHERE id=$1', [seriesId]);
    return true;
  });
}

export async function registerSeries(calendar: FastifyInstance) {
  calendar.post('/series', async (request, reply) => {
    const input = create.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error.issues.find(issue => issue.code === 'custom')?.message);
    const created = await calendarWrite(async client => {
      const { id: seriesId, event, weekdays, weekInterval, monthDays, weekendToFriday, marker: display } = input.data;
      const { rowCount } = await client.query(
        "INSERT INTO planner_series(id, color, emoji, intensity) VALUES ($1,$2,$3,coalesce($4,'normal')) ON CONFLICT (id) DO NOTHING",
        [seriesId, display.color, display.emoji, display.intensity ?? null]);
      if (rowCount) await insertRule(client, seriesId, {
        date: event.date, weekdays: weekdays ?? null, monthDays: monthDays ?? null, weekInterval: weekInterval ?? 1,
        weekendToFriday: weekendToFriday ?? false,
      }, event);
      return rowCount;
    });
    return reply.code(created ? 201 : 200).send({ id: input.data.id });
  });

  calendar.patch('/series/:id/marker', async (request, reply) => {
    const params = id.safeParse(request.params);
    const input = marker.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    try {
      const changed = await transaction(async client => {
        const { rowCount } = await client.query('SELECT 1 FROM planner_series WHERE id=$1 AND version=$2 FOR UPDATE',
          [params.data.id, input.data.version]);
        if (!rowCount) return false;
        await writeMarker(client, params.data.id, input.data, 1);
        return true;
      });
      return changed ? reply.code(204).send() : conflict(reply);
    } catch (failure) {
      if (failure instanceof MissingSeriesEmoji) return invalid(reply, nameOrEmojiMessage);
      throw failure;
    }
  });

  calendar.delete('/series/:id', async (request, reply) => {
    const params = id.safeParse(request.params);
    const input = z.object({ version }).strict().safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { rowCount } = await calendarWrite(client =>
      client.query('DELETE FROM planner_series WHERE id=$1 AND version=$2', [params.data.id, input.data.version]));
    return rowCount ? reply.code(204).send() : conflict(reply);
  });

  calendar.put('/series/:id/occurrences/:date', async (request, reply) => {
    const params = occurrence.safeParse(request.params);
    const input = edit.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { id: seriesId, date } = params.data;
    const change = input.data;
    if (change.scope === 'following' && change.event.date !== date) return invalid(reply);
    try {
      const updated = await mutateOccurrence(seriesId, date, change.version, async (client, rule, emoji) => {
        if (!change.event.title && !(change.marker ? change.marker.emoji : emoji)) throw new MissingSeriesEmoji();
        if (change.scope === 'single') await writeException(client, seriesId, date, change.event);
        else {
          await client.query('DELETE FROM planner_series_rule WHERE series_id=$1 AND starts_on > $2', [seriesId, date]);
          await insertRule(client, seriesId, {
            date, weekdays: change.weekdays ?? null, monthDays: change.monthDays ?? null,
            weekInterval: change.monthDays ? 1 : change.weekInterval ?? rule.weekInterval,
            weekendToFriday: change.weekendToFriday ?? false,
          }, change.event);
        }
        if (change.marker) await writeMarker(client, seriesId, change.marker);
      });
      return updated ? reply.code(204).send() : conflict(reply);
    } catch (failure) {
      if (failure instanceof MissingSeriesEmoji) return invalid(reply, nameOrEmojiMessage);
      throw failure;
    }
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
