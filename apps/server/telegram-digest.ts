import { Temporal } from '@js-temporal/polyfill';
import { zone } from '../../packages/domain/calendar.js';
import { cycleStatus } from '../../packages/domain/cycle.js';
import type { CycleStatus } from '../../packages/domain/cycle.js';
import { pool, transaction } from './db.js';
import { agendaLines } from './telegram-calendar.js';
import type { Answer } from './telegram-calendar.js';
import { trackerQuestions } from './telegram-tracker.js';

type Send = (answer: Answer) => Promise<unknown>;
type Digest = { kind: string; from: number; until: number; build: (date: Temporal.PlainDate) => Promise<Answer | null> };

function plural(count: number, one: string, few: string, many: string) {
  const form = new Intl.PluralRules('ru').select(count);
  return `${count} ${form === 'one' ? one : form === 'few' ? few : many}`;
}
const days = (count: number) => plural(count, 'день', 'дня', 'дней');
const longDate = (date: Temporal.PlainDate) => date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });

const symptoms: Record<Exclude<CycleStatus['phase'], 'late' | 'unknown'>, { title: string; text: string }> = {
  period: { title: '🩸 Менструация', text: 'Возможны спазмы внизу живота, тяжесть в пояснице, усталость и сонливость. Тепло, вода и спокойный темп обычно помогают.' },
  follicular: { title: '🌱 Фолликулярная фаза', text: 'Обычно прибавляется энергии, настроение ровнее, тренировки и сложные дела даются легче.' },
  ovulation: { title: '💧 Ориентировочное окно овуляции', text: 'Возможны прилив сил, повышенное либидо, более обильные прозрачные выделения, иногда тянет низ живота с одной стороны. Это прогноз по датам, для контрацепции он не подходит.' },
  luteal: { title: '🌙 Лютеиновая фаза', text: 'Темп может замедляться: чаще хочется есть и спать, грудь бывает чувствительнее.' },
  pms: { title: '🌪 ПМС', text: 'Возможны раздражительность, плаксивость, отёки, тяга к сладкому, чувствительная грудь, высыпания и плохой сон.' },
};

export function cycleMessage(status: CycleStatus): string {
  const heading = `Сегодня ${status.day}-й день цикла.`;
  if (status.phase === 'unknown') return `${heading}\nДля прогноза пока мало свежих отметок. Отметь последние месячные в трекере.`;
  if (status.phase === 'late') {
    const late = -status.daysToNext;
    const advice = late > 7 ? ' Если для тебя это необычно, можно сделать тест или спросить врача.' : '';
    return `${heading}\n\n🩸 ${late === 0 ? 'По прогнозу месячные начинаются сегодня.' : `Месячные ожидались ${days(late)} назад.`} ` +
      `Сдвиг на несколько дней бывает из-за стресса, перелётов и недосыпа.${advice}\nЕсли уже начались, отметь их в трекере.`;
  }
  const { title, text } = symptoms[status.phase];
  const lead = status.phase !== 'pms' ? ''
    : status.phaseDay === 1 ? 'Вера, по прогнозу начался ПМС. Можешь начинать психовать на пустом месте.\n\n'
      : 'Напоминаю: это не люди ебнулись, это у тебя бушуют гормоны.\n\n';
  return `${lead}${heading}\n\n${title}\n${text}\n\nСледующие месячные примерно ${longDate(status.next)}, через ${days(status.daysToNext)}.`;
}

export const digests: Digest[] = [
  { kind: 'morning', from: 9, until: 12, build: async date => {
    const heading = date.toLocaleString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    return { text: `Доброе утро! Сегодня ${heading}.\n\n${await agendaLines(date.toString()) || 'Дел в календаре нет.'}` };
  } },
  { kind: 'cycle', from: 13, until: 18, build: async date => {
    const { rows } = await pool.query<{ date: string }>(`
      SELECT to_char(recorded_on, 'YYYY-MM-DD') AS date FROM planner_cycle_day WHERE recorded_on <= $1 ORDER BY recorded_on
    `, [date.toString()]);
    const status = cycleStatus(rows.map(row => row.date), date);
    return status && { text: cycleMessage(status) };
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
