import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { asInstant, durationMinutes, endAfter, eventLabel, oneOffInput, today, visibleEnd } from '../../packages/domain/calendar.js';
import type { Color, Entry, EventInput } from '../../packages/domain/calendar.js';
import { withCalendarMarkers } from './calendar-settings.js';
import { calendarEntries, deleteEvent, insertEvent, readCalendarEntries, updateEvent } from './calendar-store.js';
import { calendarWrite } from './db.js';
import { undoCycle } from './telegram-cycle.js';
import type { CycleAction } from './telegram-cycle.js';
import { trackerSummary } from './telegram-lookup.js';
import { markNamedHabit } from './telegram-tracker.js';
import { addTodos, showTodos, undoTodos } from './telegram-todo.js';
import type { TodoAction } from './telegram-todo.js';
import { addReminder, cancelReminder, showReminders, undoReminder } from './telegram-reminders.js';
import type { ReminderAction } from './telegram-reminders.js';
import { careAnswer } from './telegram-care.js';
import { mentions } from './telegram-intent.js';
import type { Draft } from './telegram-intent.js';

type Action = { kind: 'create'; id: string; event: EventInput }
  | { kind: 'move'; original: Entry; event: EventInput }
  | { kind: 'cancel'; original: Entry };
type Overlap = { id: string; version: number; label: string };
type Record = { action: Action | CycleAction | TodoAction | ReminderAction; overlaps: Overlap[]; revision: number; state: 'pending' | 'saved' | 'skipped' | 'undone'; result: Answer | null; expired: boolean };
export type Button = { text: string } & ({ callback_data: string } | { url: string } | { web_app: { url: string } });
export type Answer = { text: string; buttons?: { text: string; callback_data: string }[]; keyboard?: Button[][]; clarify?: boolean; photo?: string };

const ask = (text: string): Answer => ({ text, clarify: true });
const defaultDuration = 60;
const moscow = ' по Москве';
export function dateLabel(date: string) {
  const value = Temporal.PlainDate.from(date);
  return value.toLocaleString('ru-RU', { day: 'numeric', month: 'long',
    ...(value.year === today().year ? {} : { year: 'numeric' }) });
}
const describe = (event: EventInput) => {
  const end = event.endDate !== event.date && event.endDate ? dateLabel(event.endDate) + ', ' : '';
  return event.kind === 'timed' ? `${dateLabel(event.date)}, ${event.startTime}–${end}${event.endTime}${moscow}`
    : event.kind === 'period' ? `${dateLabel(event.date)} — ${dateLabel(event.endDate ?? event.date)}` : dateLabel(event.date);
};

const named = (event: EventInput) => (event.emoji ? event.emoji + ' ' : '') + `«${event.title}»`;

// Reuses the look of the latest similar event, e.g. «массаж у Ани» takes 💆‍♀️ from «Массаж».
async function familiarLook(client: PoolClient, title: string) {
  const { rows } = await client.query<{ title: string; emoji: string; color: Color }>(`
    SELECT title, emoji, color FROM (
      SELECT title, emoji, color, starts_on FROM planner_event
      UNION ALL
      SELECT rule.title, series.emoji, series.color, rule.starts_on
      FROM planner_series series JOIN planner_series_rule rule ON rule.series_id = series.id
    ) past WHERE emoji IS NOT NULL AND title <> '' ORDER BY starts_on DESC
  `);
  return rows.find(past => mentions(title, past.title));
}

function writableFields(entry: Entry): EventInput {
  const { id, version, calendarMarker, series, startTime, endTime, ...fields } = entry;
  return { ...fields, startTime: startTime ?? undefined, endTime: endTime ?? undefined };
}

// Only meetings with a set time compete for a slot. Vacations, blocked days and notes never do.
async function conflicts(client: PoolClient, action: Action): Promise<Overlap[]> {
  if (action.kind === 'cancel' || action.event.kind !== 'timed') return [];
  const event = action.event;
  const endDate = event.endDate ?? event.date;
  const start = asInstant(event.date, event.startTime!);
  const end = asInstant(endDate, event.endTime!);
  const entries = await readCalendarEntries(client, event.date, endDate);
  return entries.filter(item => {
    if (action.kind === 'move' && item.id === action.original.id) return false;
    return item.kind === 'timed' && item.startTime && item.endTime &&
      asInstant(item.date, item.startTime) < end && asInstant(item.endDate, item.endTime) > start;
  }).map(item => ({ id: item.id, version: item.version, label: `${eventLabel(item)} · ${describe(item)}` }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function confirm(update: number, action: Action, overlaps: Overlap[], revision = 1) {
  const event = action.kind === 'cancel' ? action.original : action.event;
  const verb = { create: 'Добавить', move: 'Перенести', cancel: 'Отменить' }[action.kind];
  const conflict = overlaps.length ? '\n\nПересечения:\n' + overlaps.slice(0, 5).map(item => '• ' + item.label).join('\n') : '';
  return {
    text: `${verb} ${named(event)} · ${describe(event)}?${conflict}`,
    buttons: [
      { text: action.kind === 'cancel' ? 'Да, отменить встречу' : 'Сохранить', callback_data: `save:${update}:${revision}` },
      { text: 'Пропустить', callback_data: 'skip:' + update },
    ],
  };
}

async function apply(client: PoolClient, update: number, action: Action): Promise<Answer> {
  const change = action.kind === 'create' ? (await insertEvent(client, action.id, action.event)).created
    : action.kind === 'move' ? await updateEvent(client, action.original.id, action.original.version, action.event)
    : await deleteEvent(client, action.original.id, action.original.version);
  const event = action.kind === 'cancel' ? action.original : action.event;
  const label = { create: 'Добавила', move: 'Перенесла', cancel: 'Отменила' }[action.kind];
  const result: Answer = change ? {
    text: `${label}: ${named(event)} · ${describe(event)}.`,
    buttons: [{ text: 'Отменить действие', callback_data: 'undo:' + update }],
  } : { text: 'Событие уже изменилось. Повтори команду с актуальными данными.' };
  await client.query('UPDATE planner_telegram_command SET state=$2, result=$3 WHERE update_id=$1',
    [update, change ? 'saved' : 'skipped', result]);
  return result;
}

async function command(client: PoolClient, update: number) {
  const { rows } = await client.query<Record>(`
    SELECT action, conflict_entries AS "overlaps", revision, state, result, created_at < now() - interval '24 hours' AS expired
    FROM planner_telegram_command WHERE update_id=$1
  `, [update]);
  return rows[0];
}

/** Things to do on the day. Periods such as a vacation are the background of the day, so they are not listed. */
export async function agendaLines(date: string) {
  const entries = await withCalendarMarkers(await calendarEntries(date, date), date, date);
  const listed = entries.filter(entry => entry.kind !== 'period' && visibleEnd(entry) >= date).sort((a, b) =>
    (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.title.localeCompare(b.title, 'ru'));
  const lines = listed.slice(0, 20).map(item => {
    const emoji = item.title ? item.series?.emoji ?? item.emoji : null;
    const when = item.kind === 'note' ? '' : item.kind === 'timed' && item.date === date && item.endDate === date
      ? ` · ${item.startTime}–${item.endTime}` : ' · ' + describe(item);
    return `• ${emoji ? emoji + ' ' : ''}${eventLabel(item)}${when}`;
  });
  if (listed.length > lines.length) lines.push(`Ещё событий: ${listed.length - lines.length}.`);
  return lines.join('\n');
}

async function agendaRange(from: string, until: string) {
  const first = Temporal.PlainDate.from(from);
  const count = Math.min(first.until(until).days + 1, 31);
  const days: string[] = [];
  let free = 0;
  for (let index = 0; index < count; index++) {
    const date = first.add({ days: index });
    const lines = await agendaLines(date.toString());
    if (!lines) free += 1;
    if (lines || count <= 7) days.push(`${date.toLocaleString('ru-RU', { weekday: 'short' })}, ${dateLabel(date.toString())}${lines ? '\n' + lines : ': свободно'}`);
  }
  if (free && count > 7) days.push(days.length ? 'Остальные дни свободны.' : `${dateLabel(from)} – ${dateLabel(first.add({ days: count - 1 }).toString())}: всё свободно.`);
  // Telegram rejects messages over 4096 characters.
  const text = days.join('\n\n');
  return text.length > 4000 ? text.slice(0, text.lastIndexOf('\n', 3900)) + '\n\nДальше не поместилось, спроси про период покороче.' : text;
}

export async function search(title: string, first: Temporal.PlainDate, last: Temporal.PlainDate) {
  const [from, until] = [first.toString(), last.toString()];
  return (await withCalendarMarkers(await calendarEntries(from, until), from, until))
    .filter(item => { const label = eventLabel(item); return mentions(label, title) || mentions(title, label); })
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '').localeCompare(b.startTime ?? ''));
}

async function findEvents(title: string) {
  const now = today();
  const line = (item: Entry) => `• ${item.emoji ? item.emoji + ' ' : ''}${eventLabel(item)} · ${describe(item)}`;
  const next = (await search(title, now, now.add({ years: 1 }))).slice(0, 3);
  const past = (await search(title, now.subtract({ years: 1 }), now.subtract({ days: 1 }))).filter(item => visibleEnd(item) < now.toString()).at(-1);
  if (!next.length && !past) return `Не нашла «${title}» ни в прошлом году, ни на год вперёд.`;
  return [next.length ? 'Впереди:\n' + next.map(line).join('\n') : 'Впереди такого нет.', past && 'В прошлый раз:\n' + line(past)].filter(Boolean).join('\n\n');
}

export async function executeTelegramCommand(update: number, draft: Draft, voice = false): Promise<Answer> {
  if (draft.question) return ask(draft.question);
  if (draft.intent === 'talk') return { text: draft.reply || 'Не поняла. Скажи, пожалуйста, другими словами.' };
  const care = careAnswer(draft);
  if (care) return care;
  if (draft.intent === 'agenda') {
    if (!draft.date) return ask('За какой день показать события?');
    if (draft.until && draft.until > draft.date) return { text: await agendaRange(draft.date, draft.until) };
    const lines = await agendaLines(draft.date);
    return { text: lines ? `${dateLabel(draft.date)}\n${lines}` : `${dateLabel(draft.date)}: свободный день.` };
  }
  if (draft.intent === 'tracker') {
    const from = draft.date ?? today().toString();
    const until = draft.until && draft.until > from ? draft.until : from;
    return { text: await trackerSummary(draft.metrics?.length ? [...new Set(draft.metrics)] : ['steps', 'sleep', 'pulse', 'weight', 'habits'], from, until) };
  }
  if (draft.intent === 'todo') return draft.todos?.length ? addTodos(update, draft.todos) : showTodos();
  if (draft.intent === 'remind') {
    const { text, inMinutes, beforeMinutes, repeat } = draft.reminder ?? {};
    if (!text || draft.date || draft.time || inMinutes || beforeMinutes != null || repeat) return addReminder(update, draft);
    // Without any time the thing is kept in the list instead of being lost behind a question.
    const saved = await addTodos(update, [text.slice(0, 200)]);
    return { ...saved, text: saved.text + '\n\nЕсли нужно напоминание, напиши когда, например «напомни об этом в 19:00».' };
  }
  if (draft.intent === 'show_reminders') return showReminders();
  if (draft.intent === 'cancel_reminder') return cancelReminder(draft.title, !!draft.reminder?.all);
  if (draft.intent === 'mark_habit') return markNamedHabit(draft.title, draft.date ?? today().toString());
  if (!draft.title) return ask(draft.intent === 'find_event' ? 'Какое событие найти?' : 'Как называется событие?');
  if (draft.intent === 'find_event') return { text: await findEvents(draft.title) };
  if (!draft.date && draft.intent !== 'create_event') {
    // «Перенеси маникюр на 6-е» names no current day, so the nearest one ahead is meant.
    const nearest = (await search(draft.title, today(), today().add({ years: 1 }))).find(item => !item.calendarMarker && item.date >= today().toString());
    if (!nearest) return { text: `Не нашла «${draft.title}» в календаре на год вперёд.` };
    return executeTelegramCommand(update, { ...draft, date: nearest.date }, voice);
  }
  if (!draft.date) return ask(draft.intent === 'create_event' ? 'На какую дату поставить событие?' : 'На какой день сейчас записано событие?');

  const { title, date } = draft;
  let event: EventInput | undefined;
  if (draft.intent === 'create_event') {
    // A missing time is not worth a question: the event is saved without one.
    if (draft.allDay || draft.blockDay || !draft.time) event = { title, date, kind: 'note', color: 'violet',
      unavailability: draft.blockDay ? { from: date, through: date } : undefined };
    else {
      event = { title, date, kind: 'timed', startTime: draft.time, color: 'violet',
        ...endAfter(date, draft.time, draft.durationMinutes ?? defaultDuration) };
    }
  }

  return calendarWrite(async client => {
    const existing = await command(client, update);
    if (existing) return existing.result ?? { text: 'Эта команда уже обработана.' };
    let action: Action;
    let inexact = false;
    if (event) {
      const familiar = await familiarLook(client, title);
      action = { kind: 'create', id: randomUUID(), event: { ...event,
        emoji: familiar?.emoji ?? draft.emoji ?? null, color: familiar?.color ?? event.color } };
    } else {
      const candidates = (await readCalendarEntries(client, date, date)).filter(item =>
        item.date === date && (!draft.time || item.startTime === draft.time));
      let match = candidates.filter(item => item.title.toLocaleLowerCase('ru').includes(title.toLocaleLowerCase('ru')));
      if (!match.length) {
        match = candidates.filter(item => mentions(item.title, title));
        inexact = true;
      }
      if (!match.length) return ask('На эту дату не нашла подходящее событие. Уточни название или дату.');
      if (match.length > 1) return ask('Нашла несколько событий. Уточни точное название или время начала.');
      const [original] = match;
      if (original.series || original.kind === 'period') return { text: 'Повторяющиеся события и периоды пока меняются в календаре.' };
      if (draft.intent === 'cancel_event') action = { kind: 'cancel', original };
      else {
        if (!draft.newDate && !draft.newTime) return ask('На какую дату или время перенести событие?');
        const newDate = draft.newDate ?? original.date;
        const fields = writableFields(original);
        if (fields.unavailability) fields.unavailability = { from: newDate, through: newDate };
        if (original.kind === 'timed') {
          const startTime = draft.newTime ?? original.startTime!;
          event = { ...fields, date: newDate, startTime, ...endAfter(newDate, startTime, durationMinutes(original)) };
        } else if (draft.newTime) {
          event = { ...fields, date: newDate, kind: 'timed', startTime: draft.newTime, unavailability: null,
            ...endAfter(newDate, draft.newTime, draft.durationMinutes ?? defaultDuration) };
        } else event = { ...fields, date: newDate, endDate: newDate };
        action = { kind: 'move', original, event };
      }
    }
    if (action.kind !== 'cancel' && !oneOffInput.safeParse(action.event).success) return ask('Уточни дату и время события.');
    const overlaps = await conflicts(client, action);
    const confirmation = voice || inexact || action.kind === 'cancel' || overlaps.length > 0;
    const result = confirmation ? confirm(update, action, overlaps) : null;
    await client.query(`
      INSERT INTO planner_telegram_command (update_id,action,conflict_entries,state,result)
      VALUES ($1,$2,$3,'pending',$4)
    `, [update, action, JSON.stringify(overlaps), result]);
    return result ?? apply(client, update, action);
  });
}

export function telegramDecision(update: number, decision: 'save' | 'skip' | 'undo', revision?: number) {
  return calendarWrite(async client => {
    const stored = await command(client, update);
    if (!stored?.action || stored.expired) return { text: 'Срок действия кнопки истёк. Отправь команду заново.' };
    const { action } = stored;
    if (action.kind === 'cycle') {
      if (decision !== 'undo' || stored.state !== 'saved') return { text: 'Эта кнопка уже не действует.' };
      await undoCycle(client, action);
      const result = { text: action.marked ? 'Отметки о месячных сняты обратно.' : 'Отметки о месячных вернула.' };
      await client.query("UPDATE planner_telegram_command SET state='undone', result=$2 WHERE update_id=$1", [update, result]);
      return result;
    }
    if (action.kind === 'todo' || action.kind === 'reminder') {
      if (decision !== 'undo' || stored.state !== 'saved') return { text: 'Эта кнопка уже не действует.' };
      if (action.kind === 'todo') await undoTodos(client, action);
      else await undoReminder(client, action);
      const result = { text: action.kind === 'todo' ? 'Убрала из списка.' : 'Напоминание убрала.' };
      await client.query("UPDATE planner_telegram_command SET state='undone', result=$2 WHERE update_id=$1", [update, result]);
      return result;
    }
    if (decision === 'undo' && stored.state === 'saved') {
      const undone = action.kind === 'create' ? await deleteEvent(client, action.id, 1)
        : action.kind === 'move' ? await updateEvent(client, action.original.id, action.original.version + 1, writableFields(action.original))
        : (await insertEvent(client, action.original.id, writableFields(action.original), action.original.version + 1)).created;
      if (!undone) return { text: 'После команды событие изменилось. Открой актуальную запись в календаре.' };
      await client.query("UPDATE planner_telegram_command SET state='undone', result=$2 WHERE update_id=$1",
        [update, { text: 'Действие отменено.' }]);
      return { text: 'Действие отменено.' };
    }
    if (stored.state !== 'pending' || decision === 'undo') return { text: 'Эта кнопка уже не действует.' };
    if (decision === 'skip') {
      const result = { text: 'Пропустила.' };
      await client.query("UPDATE planner_telegram_command SET state='skipped', result=$2 WHERE update_id=$1", [update, result]);
      return result;
    }
    if (revision !== stored.revision) return { text: 'Расписание изменилось. Нажми кнопку в новом сообщении.' };
    const overlaps = await conflicts(client, action);
    if (overlaps.some(item => !stored.overlaps.some(before =>
      before.id === item.id && before.version === item.version))) {
      const result = confirm(update, action, overlaps, stored.revision + 1);
      await client.query('UPDATE planner_telegram_command SET conflict_entries=$2, result=$3, revision=revision+1 WHERE update_id=$1',
        [update, JSON.stringify(overlaps), result]);
      return { ...result, text: 'Расписание изменилось. Проверь ещё раз.\n\n' + result.text };
    }
    return apply(client, update, action);
  });
}
