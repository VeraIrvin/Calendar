import type { PoolClient } from 'pg';
import { asInstant } from '../../packages/domain/calendar.js';
import type { Entry, EventInput } from '../../packages/domain/calendar.js';
import { transaction } from './db.js';
import { expandSeries } from './series.js';

const columns = `id, version, title, kind, color, emoji, intensity, notes,
  to_char(starts_on, 'YYYY-MM-DD') AS date,
  to_char(ends_on, 'YYYY-MM-DD') AS "endDate",
  to_char(starts_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "startTime",
  to_char(ends_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "endTime",
  CASE WHEN unavailable_from IS NOT NULL THEN json_build_object(
    'from', to_char(unavailable_from, 'YYYY-MM-DD'), 'through', to_char(unavailable_through, 'YYYY-MM-DD')
  ) END AS unavailability`;

function values(entry: EventInput) {
  const end = entry.kind === 'note' ? entry.date : entry.endDate ?? entry.date;
  return [
    entry.title, entry.kind, entry.date, end,
    entry.kind === 'timed' ? asInstant(entry.date, entry.startTime!) : null,
    entry.kind === 'timed' ? asInstant(end, entry.endTime!) : null,
    entry.color, entry.notes ?? '',
    entry.unavailability?.from ?? null, entry.unavailability?.through ?? null,
    entry.emoji ?? null,
    entry.intensity ?? null,
  ];
}

export async function readCalendarEntries(client: PoolClient, first: string, last: string): Promise<Entry[]> {
  const { rows } = await client.query<Entry>(`
    SELECT ${columns} FROM planner_event
    WHERE daterange(starts_on, ends_on, '[]') && daterange($1::date, $2::date, '[]')
  `, [first, last]);
  return [...rows, ...await expandSeries(client, first, last)];
}

export function calendarEntries(first: string, last: string) {
  return transaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return readCalendarEntries(client, first, last);
  });
}

export async function insertEvent(client: PoolClient, id: string, event: EventInput, version = 1) {
  const { rows } = await client.query<Entry>(`
    INSERT INTO planner_event(id, title, kind, starts_on, ends_on, starts_at, ends_at, color, notes, unavailable_from, unavailable_through, emoji, intensity, version)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,coalesce($13,'normal'),$14) ON CONFLICT (id) DO NOTHING
    RETURNING ${columns}
  `, [id, ...values(event), version]);
  if (rows[0]) return { entry: rows[0], created: true };
  const existing = await client.query<Entry>(`SELECT ${columns} FROM planner_event WHERE id=$1`, [id]);
  return { entry: existing.rows[0], created: false };
}

export async function updateEvent(client: PoolClient, id: string, version: number, event: EventInput) {
  const { rows } = await client.query<Entry>(`
    UPDATE planner_event SET title=$3, kind=$4, starts_on=$5, ends_on=$6, starts_at=$7,
      ends_at=$8, color=$9, notes=$10, unavailable_from=$11, unavailable_through=$12, emoji=$13,
      intensity=coalesce($14,intensity), version=version+1
    WHERE id=$1 AND version=$2 RETURNING ${columns}
  `, [id, version, ...values(event)]);
  return rows[0];
}

export async function deleteEvent(client: PoolClient, id: string, version: number) {
  const result = await client.query('DELETE FROM planner_event WHERE id=$1 AND version=$2', [id, version]);
  return result.rowCount === 1;
}
