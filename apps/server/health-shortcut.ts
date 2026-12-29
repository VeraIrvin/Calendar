import type { PoolClient } from 'pg';
import type { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day } from '../../packages/domain/calendar.js';

// A list of Health samples put into a JSON text field arrives as one value per line; a single sample can be a bare number.
const cell = z.union([z.string().max(300_000), z.number()]);
const lines = z.union([cell, z.array(cell).max(10_000)]).optional().transform(value =>
  [value ?? []].flat().flatMap(item => String(item).split('\n')).map(item => item.trim()).filter(Boolean));

/** Daily totals sent by the iPhone Shortcuts app: values and their dates come as parallel lists. */
export const shortcutInput = z.object({
  steps: lines, days: lines, phone: lines, phoneDays: lines, pulse: lines, pulseDays: lines, resting: lines, restingDays: lines,
  sleep: lines, sleepStart: lines, sleepEnd: lines,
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

// "In the last 7 days" counts from the current minute, so the oldest day can be cut and is left out.
const withoutCutDay = <Row extends { date: string }>(rows: Row[]) =>
  rows.sort((a, b) => a.date.localeCompare(b.date)).slice(rows.length > 1 ? 1 : 0);

export function dailyValues(values: string[], dates: string[], min: number, max: number) {
  if (values.length !== dates.length) return;
  const rows = values.map((value, index) => ({ date: dates[index].slice(0, 10), value: sampleNumber(value, max) }));
  if (rows.some(row => !day.safeParse(row.date).success || !(row.value >= min && row.value <= max))) return;
  if (new Set(rows.map(row => row.date)).size !== rows.length) return;
  return withoutCutDay(rows);
}

/**
 * Shortcuts adds up the steps of the watch and the phone, so each device comes as its own list.
 * Like Apple Health, the watch is trusted first. The phone replaces it only in an hour when the watch missed most of
 * the steps, that is when it was not worn; taking the larger count every hour would add up the noise of both devices.
 * Compared with five known days of Apple Health, a quarter differs by less than 1%, a half by up to 3%.
 */
const missed = 0.25;
export function mergeSteps(watch: [values: string[], times: string[]], phone: [values: string[], times: string[]], max: number) {
  const lists = [watch, phone].map(([values, times]) => {
    const rows = values.map((value, index) => ({ time: (times[index] ?? '').slice(0, 13), value: sampleNumber(value, max) }));
    const valid = values.length === times.length && new Set(rows.map(row => row.time)).size === rows.length && rows.every(row =>
      /^\d{4}-\d{2}-\d{2}(T\d{2})?$/.test(row.time) && day.safeParse(row.time.slice(0, 10)).success && row.value >= 0 && row.value <= max);
    return valid ? rows : undefined;
  });
  const [first, second] = lists;
  if (!first || !second) return;
  // A daily total next to hourly ones would be counted twice.
  const hourly = (rows: { time: string }[]) => rows.some(row => row.time.length > 10 && !row.time.endsWith('T00'));
  if (first.length && second.length && hourly(first) !== hourly(second)) return;
  const slots = new Map<string, number>();
  for (const { time, value } of first) slots.set(time, value);
  for (const { time, value } of second) if ((slots.get(time) ?? 0) < value * missed) slots.set(time, value);
  const days = new Map<string, number>();
  for (const [time, value] of slots) days.set(time.slice(0, 10), (days.get(time.slice(0, 10)) ?? 0) + value);
  return withoutCutDay([...days].map(([date, value]) => ({ date, value })));
}

/** Heart rate comes as separate samples, which give the range of a day, or as one average per day. */
export function pulseDays(values: string[], times: string[]) {
  if (values.length !== times.length) return;
  const days = new Map<string, number[]>();
  for (const [index, text] of values.entries()) {
    const date = times[index].slice(0, 10);
    const value = sampleNumber(text, 300);
    if (!day.safeParse(date).success || !(value >= 20 && value <= 300)) return;
    days.set(date, [...(days.get(date) ?? []), value]);
  }
  const samples = [...days.values()].some(list => list.length > 1);
  return withoutCutDay([...days].map(([date, list]) => ({
    date, value: Math.round(list.reduce((sum, value) => sum + value, 0) / list.length),
    low: samples ? Math.min(...list) : null, high: samples ? Math.max(...list) : null,
  })));
}

/** What one device counted on a day, shown in the answer so that a wrong source in the shortcut is noticed. */
export const deviceTotal = (values: string[], times: string[], date: string, max: number) =>
  values.reduce((sum, value, index) => sum + (times[index]?.startsWith(date) ? sampleNumber(value, max) : 0), 0);

/** Digits and letters are masked, so the log shows the format of a refused value but not the value. */
export const sampleShape = (values: string[]) =>
  `${values.length}: ${(values[0] ?? '').slice(0, 40).replace(/\d/g, '9').replace(/\p{L}/gu, 'a')}`;

export async function saveRestingPulse(client: PoolClient, rows: { date: string; value: number }[], received: Temporal.Instant) {
  for (const row of rows) {
    await client.query(`
      INSERT INTO planner_pulse(day, resting, updated_at) VALUES ($1,$2,$3)
      ON CONFLICT (day) DO UPDATE SET resting=EXCLUDED.resting, updated_at=EXCLUDED.updated_at
    `, [row.date, row.value, received.toString()]);
  }
}

export async function savePulseDays(client: PoolClient, rows: NonNullable<ReturnType<typeof pulseDays>>, received: Temporal.Instant) {
  for (const row of rows) {
    // An average alone keeps the range that is already known.
    await client.query(`
      INSERT INTO planner_pulse(day, low, average, high, updated_at) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (day) DO UPDATE SET low=coalesce(EXCLUDED.low, planner_pulse.low), average=EXCLUDED.average,
        high=coalesce(EXCLUDED.high, planner_pulse.high), updated_at=EXCLUDED.updated_at
    `, [row.date, row.low, row.value, row.high, received.toString()]);
  }
}
