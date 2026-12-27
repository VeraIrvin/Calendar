import { Temporal } from '@js-temporal/polyfill';
import { zone } from '../../packages/domain/calendar.js';
import { pool, transaction } from './db.js';
import { agendaLines } from './telegram-calendar.js';
import type { Answer } from './telegram-calendar.js';
import { cycleMessage, readCycleStatus } from './telegram-cycle.js';
import { trackerQuestions } from './telegram-tracker.js';

type Send = (answer: Answer) => Promise<unknown>;
type Digest = { kind: string; from: number; until: number; build: (date: Temporal.PlainDate) => Promise<Answer | null> };

export const digests: Digest[] = [
  { kind: 'morning', from: 9, until: 12, build: async date => {
    const heading = date.toLocaleString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    return { text: `Доброе утро! Сегодня ${heading}.\n\n${await agendaLines(date.toString()) || 'Дел в календаре нет.'}` };
  } },
  { kind: 'cycle', from: 13, until: 18, build: async date => {
    const status = await readCycleStatus(date);
    return status && { text: cycleMessage(status) };
  } },
  // Pictures of tonight's jars come from the cosmetics page, which numbers its four-day cycle by days since the epoch.
  { kind: 'care', from: 20, until: 24, build: async date => {
    const day = Temporal.PlainDate.from('1970-01-01').until(date).days;
    return { text: '', photo: `https://verairvin.com/cosmetics/evening-${day % 4}.png?date=${date}` };
  } },
  { kind: 'evening', from: 21, until: 24, build: date => trackerQuestions(date.toString()) },
];

/** Sends every digest whose Moscow time window is open, once a day each. A failed send is retried on the next call. */
export async function sendDueDigests(send: Send, now = Temporal.Now.instant()) {
  const moment = now.toZonedDateTimeISO(zone);
  const date = moment.toPlainDate();
  const failures: unknown[] = [];
  for (const { kind, build } of digests.filter(item => moment.hour >= item.from && moment.hour < item.until)) {
    try {
      const sent = await pool.query('SELECT 1 FROM planner_telegram_digest WHERE day=$1 AND kind=$2', [date.toString(), kind]);
      if (sent.rowCount) continue;
      const message = await build(date);
      await transaction(async client => {
        const claimed = await client.query(
          'INSERT INTO planner_telegram_digest(day, kind) VALUES ($1,$2) ON CONFLICT DO NOTHING', [date.toString(), kind]);
        if (claimed.rowCount && message) await send(message);
      });
    } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Digest failed');
}
