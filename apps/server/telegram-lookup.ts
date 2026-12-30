import { Temporal } from '@js-temporal/polyfill';
import { duration } from '../../packages/domain/health.js';
import type { PulseDay, SleepNight } from '../../packages/domain/health.js';
import type { Metric } from './telegram-intent.js';
import { pool } from './db.js';

// Personal numbers are read and worded here. The language model only names the metric and the dates and never sees the values.
const number = (value: number, digits = 0) => value.toLocaleString('ru-RU', { maximumFractionDigits: digits });
const label = (date: string) => Temporal.PlainDate.from(date).toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const between = (from: string, until: string) => from === until ? label(from) : `${label(from)} – ${label(until)}`;

function summary(title: string, from: string, until: string, days: { date: string; value: number; text: string }[], show: (value: number) => string) {
  const heading = `${title}, ${between(from, until)}`;
  if (!days.length) return `${heading}: данных нет.`;
  if (from === until) return `${heading}: ${days[0].text}.`;
  const middle = `В среднем ${show(mean(days.map(day => day.value)))}.`;
  return [heading, ...(days.length <= 10 ? days.map(day => `• ${label(day.date)}: ${day.text}`) : []), middle].join('\n');
}

async function sleep(from: string, until: string) {
  const { rows } = await pool.query<SleepNight>(`
    SELECT to_char(day,'YYYY-MM-DD') AS date, asleep, core, deep, rem, awake, to_char(started_at,'HH24:MI') AS start, to_char(ended_at,'HH24:MI') AS "end", naps
    FROM planner_sleep WHERE day BETWEEN $1 AND $2 ORDER BY day`, [from, until]);
  return summary('😴 Сон', from, until, rows.map(night => ({
    date: night.date, value: night.asleep, text: `${duration(night.asleep)} (${[night, ...night.naps].map(item => `${item.start}–${item.end}`).join(' и ')})`,
  })), value => duration(Math.round(value)));
}

async function pulse(from: string, until: string) {
  const { rows } = await pool.query<PulseDay>(`
    SELECT to_char(day,'YYYY-MM-DD') AS date, resting, low, average, high FROM planner_pulse WHERE day BETWEEN $1 AND $2 ORDER BY day`, [from, until]);
  return summary('❤️ Пульс', from, until, rows.flatMap(day => {
    const value = day.resting ?? day.average;
    if (value === null) return [];
    const range = day.low !== null && day.high !== null ? `, за день ${day.low}–${day.high}` : '';
    return [{ date: day.date, value, text: (day.resting !== null ? `в покое ${day.resting}` : `средний ${day.average}`) + range }];
  }), value => number(value));
}

async function weight(from: string, until: string) {
  const read = (condition: string, values: string[]) => pool.query<{ date: string; kilograms: number }>(`
    SELECT to_char(recorded_on,'YYYY-MM-DD') AS date, min(kilograms)::float8 AS kilograms FROM planner_weight_measurement
    WHERE ${condition} GROUP BY recorded_on ORDER BY recorded_on DESC LIMIT 366`, values);
  const show = (value: number) => number(value, 1) + ' кг';
  const { rows } = await read('recorded_on BETWEEN $1 AND $2', [from, until]);
  if (!rows.length) {
    const { rows: [last] } = await read('recorded_on <= $1', [until]);
    return last ? `⚖️ Последнее взвешивание ${label(last.date)}: ${show(last.kilograms)}.` : '⚖️ Взвешиваний пока нет.';
  }
  const days = rows.toReversed();
  const change = days.length > 1 ? days.at(-1)!.kilograms - days[0].kilograms : 0;
  return summary('⚖️ Вес', from, until, days.map(day => ({ date: day.date, value: day.kilograms, text: show(day.kilograms) })), show) +
    (days.length > 1 ? ` Изменение: ${change > 0 ? '+' : ''}${show(change)}.` : '');
}

/** Steps and other goals that hold one number a day. */
async function daily(from: string, until: string) {
  const { rows } = await pool.query<{ title: string; emoji: string | null; unit: string | null; date: string; amount: number }>(`
    SELECT g.title, g.emoji, g.unit, to_char(d.day,'YYYY-MM-DD') AS date, d.amount::float8 AS amount FROM planner_goal g JOIN (
      SELECT goal_id, recorded_on AS day, amount FROM planner_goal_activity WHERE kind='daily'
      UNION ALL
      SELECT h.goal_id, h.recorded_on, h.steps FROM planner_goal_health_step h WHERE NOT EXISTS (
        SELECT 1 FROM planner_goal_activity a WHERE a.goal_id=h.goal_id AND a.recorded_on=h.recorded_on AND a.kind='daily')
    ) d ON d.goal_id=g.id WHERE d.day BETWEEN $1 AND $2 ORDER BY g.starts_on, g.title, d.day`, [from, until]);
  if (!rows.length) return `👣 Шаги, ${between(from, until)}: данных нет.`;
  const titles = [...new Set(rows.map(row => `${row.emoji ?? '👣'} ${row.title}`))];
  return titles.map(title => {
    const days = rows.filter(row => `${row.emoji ?? '👣'} ${row.title}` === title);
    const show = (value: number) => [number(value, days[0].unit ? 1 : 0), days[0].unit].filter(Boolean).join(' ');
    return summary(title, from, until, days.map(day => ({ date: day.date, value: day.amount, text: show(day.amount) })), show);
  }).join('\n\n');
}

async function habits(from: string, until: string) {
  const { rows } = await pool.query<{ title: string; emoji: string | null; done: number }>(`
    SELECT g.title, g.emoji, count(a.id)::int AS done FROM planner_goal g
    LEFT JOIN planner_goal_activity a ON a.goal_id=g.id AND a.kind='habit' AND a.status='done' AND a.recorded_on BETWEEN $1 AND $2
    WHERE g.kind='habit' AND g.starts_on <= $2 AND (g.stops_on IS NULL OR g.stops_on > $1)
    GROUP BY g.id ORDER BY g.starts_on, g.title`, [from, until]);
  const total = Temporal.PlainDate.from(from).until(until).days + 1;
  return [`Привычки, ${between(from, until)}`, ...rows.map(habit => `• ${habit.emoji ? habit.emoji + ' ' : ''}${habit.title}: ` +
    (total === 1 ? habit.done ? 'сделано ✅' : 'пока нет' : `${habit.done} из ${total}`))].join('\n');
}

async function emotions(from: string, until: string) {
  const { rows } = await pool.query<{ date: string; emotions: string[] }>(`
    SELECT to_char(recorded_on,'YYYY-MM-DD') AS date, emotions FROM planner_emotion_day
    WHERE recorded_on BETWEEN $1 AND $2 AND cardinality(emotions) > 0 ORDER BY recorded_on DESC LIMIT 31`, [from, until]);
  return [`💛 Эмоции, ${between(from, until)}${rows.length ? '' : ': отметок нет.'}`,
    ...rows.toReversed().map(day => `• ${label(day.date)}: ${day.emotions.join(', ').toLocaleLowerCase('ru')}`)].join('\n');
}

/** Goals that add up over the year, such as savings. */
async function goals(until: string) {
  const { rows } = await pool.query<{ title: string; emoji: string | null; unit: string | null; amount: number }>(`
    SELECT g.title, g.emoji, g.unit, coalesce(sum(a.amount),0)::float8 AS amount FROM planner_goal g
    LEFT JOIN planner_goal_activity a ON a.goal_id=g.id AND a.kind='entries' AND a.recorded_on BETWEEN date_trunc('year',$1::date) AND $1
    WHERE g.kind='entries' AND g.starts_on <= $1 AND (g.stops_on IS NULL OR g.stops_on > $1)
    GROUP BY g.id ORDER BY g.starts_on, g.title`, [until]);
  return rows.length ? [`Цели с начала ${until.slice(0, 4)} года`, ...rows.map(goal =>
    `• ${goal.emoji ? goal.emoji + ' ' : ''}${goal.title}: ${[number(goal.amount, 2), goal.unit].filter(Boolean).join(' ')}`)].join('\n') : 'Накопительных целей пока нет.';
}

const readers: Record<Metric, (from: string, until: string) => Promise<string>> = {
  sleep, pulse, weight, steps: daily, habits, emotions, goals: (_from, until) => goals(until),
};

export async function trackerSummary(metrics: Metric[], from: string, until: string) {
  return (await Promise.all(metrics.map(metric => readers[metric](from, until)))).join('\n\n');
}
