import type { PoolClient } from 'pg';
import type { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day } from '../../packages/domain/calendar.js';

// A list of Health samples put into a JSON text field arrives as one value per line; a single sample can be a bare number.
const cell = z.union([z.string().max(20_000), z.number()]);
const lines = z.union([cell, z.array(cell).max(400)]).optional().transform(value =>
  [value ?? []].flat().flatMap(item => String(item).split('\n')).map(item => item.trim()).filter(Boolean));

/** Daily totals sent by the iPhone Shortcuts app: values and their dates come as parallel lists. */
export const shortcutInput = z.object({
  steps: lines, days: lines, pulse: lines, pulseDays: lines, resting: lines, restingDays: lines,
});

/** "8 124", "8,124", "8124,5" and "8124.5 count" depend on the region and the unit shown on the phone. */
export function sampleNumber(text: string, max: number) {
  const digits = /^\d[\d\s.,]*/.exec(text)?.[0].replace(/\s/g, '') ?? '';
  if (!digits) return NaN;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(digits)) {
    // "71,532" is a pulse of 71.5 on a Russian phone: a value too large for its kind has a decimal comma.
    const grouped = Number(digits.replaceAll(',', ''));
    if (grouped <= max) return Math.round(grouped);
  }
  return Math.round(Number(digits.replace(',', '.')));
}

export function dailyValues(values: string[], dates: string[], min: number, max: number) {
  if (values.length !== dates.length) return;
  const rows = values.map((value, index) => ({ date: dates[index].slice(0, 10), value: sampleNumber(value, max) }));
  if (rows.some(row => !day.safeParse(row.date).success || !(row.value >= min && row.value <= max))) return;
  if (new Set(rows.map(row => row.date)).size !== rows.length) return;
  // "In the last 7 days" counts from the current minute, so the oldest day can be cut and is left out.
  return rows.sort((a, b) => a.date.localeCompare(b.date)).slice(rows.length > 1 ? 1 : 0);
}

/** Digits and letters are masked, so the log shows the format of a refused value but not the value. */
export const sampleShape = (values: string[]) =>
  `${values.length}: ${(values[0] ?? '').slice(0, 40).replace(/\d/g, '9').replace(/\p{L}/gu, 'a')}`;

export async function saveDailyPulse(client: PoolClient, column: 'average' | 'resting',
  rows: { date: string; value: number }[], received: Temporal.Instant) {
  for (const row of rows) {
    await client.query(`
      INSERT INTO planner_pulse(day, ${column}, updated_at) VALUES ($1,$2,$3)
      ON CONFLICT (day) DO UPDATE SET ${column}=EXCLUDED.${column}, updated_at=EXCLUDED.updated_at
    `, [row.date, row.value, received.toString()]);
  }
}
