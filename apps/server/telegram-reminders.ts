import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { asInstant, eventLabel, zone } from '../../packages/domain/calendar.js';
import { pool, transaction } from './db.js';
import { mentions } from './telegram-intent.js';
import type { Draft } from './telegram-intent.js';
import { dateLabel, search } from './telegram-calendar.js';
import type { Answer } from './telegram-calendar.js';

export type ReminderAction = { kind: 'reminder'; id: string };
type Repeat = 'day' | 'week';
type Reminder = { id: string; body: string; due_at: Date; repeat: Repeat | null };

const ask = (text: string): Answer => ({ text, clarify: true });
const instant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());
const minute = { smallestUnit: 'minute' } as const;

function when(due: Temporal.Instant, now: Temporal.Instant, repeat: Repeat | null = null) {
  const moment = due.toZonedDateTimeISO(zone);
  const time = moment.toPlainTime().toString(minute);
  if (repeat === 'day') return `каждый день в ${time}`;
  if (repeat === 'week') return `каждую неделю (${moment.toLocaleString('ru-RU', { weekday: 'long' })}) в ${time}`;
  const days = now.toZonedDateTimeISO(zone).toPlainDate().until(moment.toPlainDate()).days;
  return `${days === 0 ? 'сегодня' : days === 1 ? 'завтра' : dateLabel(moment.toPlainDate().toString())} в ${time}`;
}
const line = (item: Reminder, now: Temporal.Instant) => `• ${item.body} · ${when(instant(item.due_at), now, item.repeat)}`;

/** Finds the moment to remind at, or returns a question when it cannot be worked out. */
async function dueAt(draft: Draft, now: Temporal.Instant): Promise<Temporal.Instant | string> {
  const { inMinutes, beforeMinutes, repeat } = draft.reminder ?? {};
  if (inMinutes) return now.add({ minutes: inMinutes }).round(minute);
  const current = now.toZonedDateTimeISO(zone);
  const today = current.toPlainDate();
  if (beforeMinutes != null && draft.title) {
    const first = draft.date ? Temporal.PlainDate.from(draft.date) : today;
    const found = (await search(draft.title, first, draft.date ? first : today.add({ years: 1 })))
      .filter(item => item.date >= first.toString());
    const event = found.find(item => item.startTime && Temporal.Instant.compare(Temporal.Instant.from(asInstant(item.date, item.startTime)), now) > 0);
    if (!event) return found.length ? `У «${eventLabel(found[0])}» не указано время. Когда напомнить?` : `Не нашла «${draft.title}» в календаре. Когда напомнить?`;
    const due = Temporal.Instant.from(asInstant(event.date, event.startTime!)).subtract({ minutes: beforeMinutes });
    return Temporal.Instant.compare(due, now) > 0 ? due : 'Это время уже прошло. Когда напомнить?';
  }
  if (!draft.date && !draft.time && !repeat) return 'Когда напомнить?';
  let date = draft.date ? Temporal.PlainDate.from(draft.date) : today;
  let time = draft.time;
  if (!time) {
    // A day without an hour is not worth a question.
    if (!repeat && date.equals(today) && current.hour >= 18) return now.add({ hours: 1 }).round(minute);
    time = !repeat && date.equals(today) && current.hour >= 10 ? '18:00' : '10:00';
  }
  let due = Temporal.Instant.from(asInstant(date.toString(), time));
  if ((repeat || !draft.date) && Temporal.Instant.compare(due, now) <= 0) {
    while (Temporal.Instant.compare(due, now) <= 0) {
      date = date.add({ days: repeat === 'week' ? 7 : 1 });
      due = Temporal.Instant.from(asInstant(date.toString(), time));
    }
  }
  return Temporal.Instant.compare(due, now) > 0 ? due : 'Это время уже прошло. Когда напомнить?';
}

export async function addReminder(update: number, draft: Draft, now = Temporal.Now.instant()): Promise<Answer> {
  const body = draft.reminder?.text ?? draft.title;
  if (!body) return ask('О чём напомнить?');
  const due = await dueAt(draft, now);
  if (typeof due === 'string') return ask(due);
  const repeat = draft.reminder?.repeat ?? null;
  return transaction(async client => {
    const id = randomUUID();
    const result: Answer = {
      text: `Напомню ${when(due, now, repeat)} по Москве: ${body}.` + (repeat ? '\n\nКогда надоест, напиши «отмени напоминание».' : ''),
      buttons: [{ text: 'Отменить действие', callback_data: 'undo:' + update }],
    };
    const action: ReminderAction = { kind: 'reminder', id };
    const { rowCount } = await client.query(`
      INSERT INTO planner_telegram_command (update_id,action,state,result) VALUES ($1,$2,'saved',$3) ON CONFLICT DO NOTHING
    `, [update, action, result]);
    if (!rowCount) return { text: 'Эта команда уже обработана.' };
    await client.query('INSERT INTO planner_reminder(id, body, due_at, repeat) VALUES ($1,$2,$3,$4)', [id, body, due.toString(), repeat]);
    return result;
  });
}

async function waiting() {
  return (await pool.query<Reminder>('SELECT id, body, due_at, repeat FROM planner_reminder WHERE sent_at IS NULL ORDER BY due_at, id')).rows;
}

export async function showReminders(now = Temporal.Now.instant()): Promise<Answer> {
  const items = await waiting();
  if (!items.length) return { text: 'Напоминаний нет.' };
  const lines = items.slice(0, 15).map(item => line(item, now));
  if (items.length > lines.length) lines.push(`И ещё: ${items.length - lines.length}.`);
  return { text: 'Напомню (время по Москве):\n' + lines.join('\n') };
}

export async function cancelReminder(title: string | null, all: boolean, now = Temporal.Now.instant()): Promise<Answer> {
  const items = await waiting();
  if (!items.length) return { text: 'Напоминаний и так нет.' };
  const found = title && !all ? items.filter(item => mentions(item.body, title) || mentions(title, item.body)) : items;
  if (!found.length) return { text: `Не нашла напоминание «${title}». Сейчас есть:\n${items.slice(0, 15).map(item => line(item, now)).join('\n')}` };
  if (found.length > 1 && !all) return ask(`Какое отменить?\n${found.slice(0, 15).map(item => line(item, now)).join('\n')}`);
  await pool.query('DELETE FROM planner_reminder WHERE id = ANY($1::uuid[])', [found.map(item => item.id)]);
  return { text: found.length > 1 ? `Отменила все напоминания: ${found.length}.` : `Больше не напомню: ${found[0].body}.` };
}

export async function undoReminder(client: PoolClient, action: ReminderAction) {
  await client.query('DELETE FROM planner_reminder WHERE id=$1', [action.id]);
}

/** What was reminded of lately, so «напомни ещё раз через час» has a subject. */
export async function lastReminder(): Promise<string | undefined> {
  const { rows } = await pool.query<{ body: string }>(`
    SELECT body FROM planner_reminder WHERE last_sent_at > now() - interval '12 hours' ORDER BY last_sent_at DESC LIMIT 1`);
  return rows[0]?.body;
}

/** Sends everything that is due. A failed send stays due and is retried on the next call, however late. */
export async function sendDueReminders(send: (answer: Answer) => Promise<unknown>, now = Temporal.Now.instant()) {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM planner_reminder WHERE sent_at IS NULL AND due_at <= $1 ORDER BY due_at, id', [now.toString()]);
  const failures: unknown[] = [];
  for (const { id } of rows) {
    try {
      await transaction(async client => {
        const { rows: [item] } = await client.query<Reminder>(`
          SELECT id, body, due_at, repeat FROM planner_reminder
          WHERE id=$1 AND sent_at IS NULL AND due_at <= $2 FOR UPDATE SKIP LOCKED`, [id, now.toString()]);
        if (!item) return;
        const due = instant(item.due_at);
        const late = due.until(now).total('minutes') > 5;
        let next = due.toZonedDateTimeISO(zone);
        while (item.repeat && Temporal.Instant.compare(next.toInstant(), now) <= 0) next = next.add({ days: item.repeat === 'week' ? 7 : 1 });
        await client.query(`
          UPDATE planner_reminder SET last_sent_at=$2, sent_at=CASE WHEN repeat IS NULL THEN $2::timestamptz END, due_at=$3 WHERE id=$1
        `, [id, now.toString(), next.toInstant().toString()]);
        await send({ text: `⏰ ${item.body}` + (late ? `\n\nПришло с опозданием, нужно было ${when(due, now)} по Москве.` : '') });
      });
    } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Reminder failed');
}
