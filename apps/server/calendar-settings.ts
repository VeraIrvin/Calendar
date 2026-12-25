import type { FastifyInstance } from 'fastify';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import type { Entry } from '../../packages/domain/calendar.js';
import { pool } from './db.js';

const defaults = [5, 20];
const numberOfDay = z.number().int().min(1).max(31);
const paydayInput = z.object({
  days: z.array(numberOfDay).max(31).refine(days => new Set(days).size === days.length),
}).strict();
const birthdayInput = z.object({
  name: z.string().trim().min(1).max(100),
  month: z.number().int().min(1).max(12),
  day: numberOfDay,
}).strict().refine(({ month, day }) => day <= Temporal.PlainDate.from({ year: 2000, month, day: 1 }).daysInMonth);
const birthdayId = z.object({ id: z.uuid() });
type Birthday = z.infer<typeof birthdayInput> & { id: string };

async function readSettings() {
  const { rows: [settings] } = await pool.query<{ paydays: number[] | null; legacy: string[] }>(`
    SELECT (SELECT payday_days FROM planner_calendar_preferences WHERE id = 1) AS paydays,
      ARRAY(SELECT s.id FROM planner_series s WHERE s.emoji = '💰' AND EXISTS (
        SELECT 1 FROM planner_series_rule r WHERE r.series_id = s.id
          AND r.weekend_to_friday AND r.month_days @> ARRAY[5,20]::smallint[] AND cardinality(r.month_days) = 2
          AND r.title = '' AND r.starts_at IS NULL
      )) AS legacy
  `);
  const { rows: birthdays } = await pool.query<Birthday>(
    'SELECT id, name, month, day FROM planner_birthday ORDER BY month, day, name, id');
  return { ...settings, birthdays };
}

function marker(date: string, calendarMarker: NonNullable<Entry['calendarMarker']>, id: string, title: string): Entry {
  return {
    id, version: 1, title, kind: 'note', date, endDate: date, calendarMarker,
    color: calendarMarker === 'payday' ? 'green' : 'pink', emoji: calendarMarker === 'payday' ? '💰' : '🎂',
  };
}

export async function withCalendarMarkers(entries: Entry[], first: string, last: string) {
  const { paydays, legacy, birthdays } = await readSettings();
  const salary = new Set<string>();
  const result: Entry[] = [];
  for (const item of entries) {
    if (!item.series || !legacy.includes(item.series.id)) result.push(item);
    else if (paydays === null) result.push({ ...item, calendarMarker: 'payday' });
  }
  const paydayDays = paydays ?? (legacy.length ? [] : defaults);
  const end = Temporal.PlainDate.from(last).add({ days: 2 });
  for (let date = Temporal.PlainDate.from(first); Temporal.PlainDate.compare(date, end) <= 0; date = date.add({ days: 1 })) {
    const key = date.toString();
    if (key <= last) {
      for (const birthday of birthdays) {
        if (date.month === birthday.month && date.day === birthday.day) {
          result.push(marker(key, 'birthday', `birthday:${birthday.id}:${key}`, `День рождения ${birthday.name}`));
        }
      }
    }
    if (paydayDays.includes(date.day)) {
      const friday = date.subtract({ days: Math.max(0, date.dayOfWeek - 5) }).toString();
      if (first <= friday && friday <= last) salary.add(friday);
    }
  }
  for (const date of salary) result.push(marker(date, 'payday', 'payday:' + date, ''));
  return result;
}

export async function readPaydays() {
  return (await readSettings()).paydays ?? defaults;
}

export async function registerCalendarSettings(app: FastifyInstance) {
  app.get('/calendar-settings', async () => {
    const { paydays, birthdays } = await readSettings();
    return { paydays: paydays ?? defaults, birthdays };
  });
  app.put('/calendar-settings/paydays', async (request, reply) => {
    const input = paydayInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: 'Выбери числа месяца от 1 до 31.' });
    const days = input.data.days.toSorted((a, b) => a - b);
    await pool.query(`
      INSERT INTO planner_calendar_preferences (id, payday_days) VALUES (1,$1)
      ON CONFLICT (id) DO UPDATE SET payday_days = EXCLUDED.payday_days
    `, [days]);
    return { paydays: days };
  });
  app.post('/calendar-settings/birthdays', async (request, reply) => {
    const input = birthdayInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: 'Укажи имя и существующую дату.' });
    const { name, month, day } = input.data;
    const { rows: [birthday] } = await pool.query<Birthday>(
      'INSERT INTO planner_birthday (name, month, day) VALUES ($1,$2,$3) RETURNING id, name, month, day',
      [name, month, day]);
    return reply.code(201).send(birthday);
  });
  app.put('/calendar-settings/birthdays/:id', async (request, reply) => {
    const params = birthdayId.safeParse(request.params);
    const input = birthdayInput.safeParse(request.body);
    if (!params.success || !input.success) return reply.code(400).send({ message: 'Укажи имя и существующую дату.' });
    const { name, month, day } = input.data;
    const { rows: [birthday] } = await pool.query<Birthday>(
      'UPDATE planner_birthday SET name=$2, month=$3, day=$4 WHERE id=$1 RETURNING id, name, month, day',
      [params.data.id, name, month, day]);
    return birthday ?? reply.code(404).send({ message: 'День рождения уже удалён.' });
  });
  app.delete('/calendar-settings/birthdays/:id', async (request, reply) => {
    const params = birthdayId.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ message: 'Некорректный день рождения.' });
    await pool.query('DELETE FROM planner_birthday WHERE id=$1', [params.data.id]);
    return reply.code(204).send();
  });
}
