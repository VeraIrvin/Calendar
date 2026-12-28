import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { cycleStatus } from '../../packages/domain/cycle.js';
import type { CycleStatus } from '../../packages/domain/cycle.js';
import { cycleAdvice } from './cycle-advice.js';
import { calendarWrite, pool } from './db.js';
import type { Answer } from './telegram-calendar.js';

type PlainDate = Temporal.PlainDate;
export type CycleAction = { kind: 'cycle'; marked: boolean; dates: string[] };
export type CycleIntent = { kind: 'status' } | { kind: 'help' }
  | { kind: 'end'; last: PlainDate }
  | { kind: 'mark' | 'unmark'; dates: PlainDate[]; problem?: 'future' | 'long' | 'missing' };

const maxDays = 14;
const months = ['янв', 'фев', 'мар', 'апр', 'ма', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const weekdays = ['понедельник', 'вторник', 'сред', 'четверг', 'пятниц', 'суббот', 'воскресень'];
const relative: Record<string, number> = { послезавтра: 2, завтра: 1, сегодня: 0, вчера: -1, позавчера: -2 };
const small: Record<string, number> = { один: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5 };
const tokens = new RegExp([
  String.raw`(?<!\d)(?<dotDay>\d{1,2})\.(?<dotMonth>\d{1,2})(?:\.(?<dotYear>\d{4}))?(?!\d)`,
  String.raw`(?:(?<ago>\d{1,2}|один|два|две|три|четыре|пять)\s+)?(?<agoUnit>день|дня|дней|недел[юи])\s+назад`,
  String.raw`(?<![\d:.])(?<number>\d{1,2})(?![\d:])(?:-?(?:го|ое|е))?(?!-?й)(?!\s*(?:день|дня|дней|раз|час))(?:\s+(?<month>(?:янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)[а-я]*)(?:\s+(?<year>\d{4}))?)?`,
  String.raw`(?<![а-я])(?<word>послезавтра|завтра|сегодня|позавчера|вчера)(?![а-я])`,
  String.raw`(?<![а-я])(?<weekday>понедельник|вторник|сред[уы]|четверг|пятниц[уы]|суббот[уы]|воскресень[ея])`,
].join('|'), 'g');

function calendarDate(year: number, month: number, day: number) {
  try { return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' }); } catch { return undefined; }
}

/** Without a year or month the latest matching day that is not in the future is meant. */
function latest(today: PlainDate, day: number, month?: number, year?: number) {
  if (month) {
    if (year) return calendarDate(year, month, day);
    const date = calendarDate(today.year, month, day);
    return date && Temporal.PlainDate.compare(date, today.add({ days: 60 })) > 0 ? calendarDate(today.year - 1, month, day) : date;
  }
  for (let back = 0; back < 3; back++) {
    const base = today.with({ day: 1 }).subtract({ months: back });
    const date = calendarDate(base.year, base.month, day);
    if (date && Temporal.PlainDate.compare(date, today) <= 0) return date;
  }
}

function readDates(text: string, today: PlainDate) {
  const found = [...text.matchAll(tokens)].map(match => ({ groups: match.groups!, start: match.index, end: match.index + match[0].length }));
  const monthOf = (value?: string) => value ? months.findIndex(prefix => value.startsWith(prefix)) + 1 : undefined;
  const dates: PlainDate[] = [];
  let month: number | undefined;
  let year: number | undefined;
  // Reading backwards lets «с 20 по 23 декабря» give its month to both numbers.
  const resolved = found.toReversed().map(({ groups, start, end }) => {
    let date: PlainDate | undefined;
    if (groups.dotDay) date = latest(today, Number(groups.dotDay), Number(groups.dotMonth), groups.dotYear ? Number(groups.dotYear) : undefined);
    else if (groups.agoUnit) {
      const count = groups.ago ? small[groups.ago] ?? Number(groups.ago) : 1;
      date = today.subtract({ days: groups.agoUnit.startsWith('недел') ? count * 7 : count });
    } else if (groups.number) {
      if (groups.month) { month = monthOf(groups.month); year = groups.year ? Number(groups.year) : undefined; }
      date = latest(today, Number(groups.number), month, year);
    } else if (groups.word) date = today.add({ days: relative[groups.word] });
    else {
      const target = weekdays.findIndex(prefix => groups.weekday.startsWith(prefix)) + 1;
      date = today.subtract({ days: (today.dayOfWeek - target + 7) % 7 });
    }
    return { date, start, end };
  }).toReversed();
  let open = false;
  for (const [index, item] of resolved.entries()) {
    if (!item.date) return { dates: [], open: false, invalid: true };
    const previous = resolved[index - 1];
    const between = previous ? text.slice(previous.end, item.start) : '';
    if (previous?.date && /^\s*(?:по|до|-|–|—)\s*$/.test(between)) {
      // «с 30 по 2 января» crosses a month boundary.
      let first = previous.date;
      if (Temporal.PlainDate.compare(first, item.date) > 0) first = first.subtract({ months: 1 });
      const count = first.until(item.date).days;
      if (count > 0 && count <= 60) for (let day = first.add({ days: dates.length && dates.at(-1)!.equals(first) ? 1 : 0 });
        Temporal.PlainDate.compare(day, item.date) <= 0; day = day.add({ days: 1 })) {
        if (!dates.some(date => date.equals(day))) dates.push(day);
      }
      if (!first.equals(previous.date)) dates.splice(0, dates.length, ...dates.filter(date => Temporal.PlainDate.compare(date, item.date!) <= 0));
      open = false;
    } else {
      dates.push(item.date);
      open = resolved.length === 1 && /(?:^|\s)со?\s*$/.test(text.slice(0, item.start));
    }
  }
  return { dates, open, invalid: false };
}

const dateRange = (first: PlainDate, last: PlainDate) => {
  const dates: PlainDate[] = [];
  for (let day = first; Temporal.PlainDate.compare(day, last) <= 0 && dates.length <= 60; day = day.add({ days: 1 })) dates.push(day);
  return dates;
};

function checked(kind: 'mark' | 'unmark', dates: PlainDate[], today: PlainDate): CycleIntent {
  if (!dates.length) return { kind, dates, problem: 'missing' };
  if (dates.some(date => Temporal.PlainDate.compare(date, today) > 0)) return { kind, dates: [], problem: 'future' };
  if (dates.length > maxDays) return { kind, dates: [], problem: 'long' };
  return { kind, dates };
}

/** Understands phrases about periods without any external service. Returns null for everything else. */
export function parseCycleText(message: string, today: PlainDate, pending?: 'mark' | 'unmark'): CycleIntent | null {
  const text = message.toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const period = /месячн|менструац|критические дни/.test(text);
  const cycle = /(?:день|дня|фаза|фазу|мой|моего) цикла?|у меня.*цикл|(?<![а-я])пмс(?![а-я])|овуляц/.test(text);
  if (!period && !cycle) {
    if (!pending) return null;
    const { dates } = readDates(text, today);
    // Only a bare date answers the pending question. Anything longer is a new command.
    return dates.length && text.split(/\s+/).length <= 6 && !/[а-я]{3,}/.test(text.replace(tokens, '')) ? checked(pending, dates, today) : null;
  }
  if (!period || /\?|задерж|(?<![а-я])(?:когда|какой|какая|сколько)(?![а-я])/.test(text)) return { kind: 'status' };
  const { dates, open, invalid } = readDates(text, today);
  const unmark = /(?<![а-я])(?:сними|снять|убери|убрать|удали|удалить|отмени|отменить|сотри|очисти|ошиб|ошиблась)|(?<![а-я])не\s+(?:\S+\s+)?(?:начал|приш|пошл|было|были)|(?<![а-я])нет\s+месячн|месячных\s+(?:\S+\s+)?(?:нет|не было)(?![а-я])/.test(text);
  const ended = /законч|прошли(?![а-я])|кончил/.test(text);
  const mark = /начал|приш|пошл|(?<![а-я])(?:отмет|постав|простав|добав|запиш|идут|были|есть)/.test(text);
  const monthOnly = !dates.length && new RegExp(`(?<![а-я])за\\s+(?:${months.join('|')})`).test(text);
  if (invalid || monthOnly) return { kind: unmark ? 'unmark' : 'mark', dates: [], problem: 'missing' };
  if (unmark) return checked('unmark', dates.length ? open ? dateRange(dates[0], today) : dates : [today], today);
  if (ended) {
    // Without a date the last day was yesterday: today is already free of it.
    const last = dates.at(-1) ?? today.subtract({ days: 1 });
    return Temporal.PlainDate.compare(last, today) > 0 ? { kind: 'mark', dates: [], problem: 'future' } : { kind: 'end', last };
  }
  const bare = !text.replace(tokens, '').replace(/месячн[а-я]*|менструац[а-я]*|критические дни|(?<![а-я])(?:у|меня|с|со|по|до|и|в|мои|за)(?![а-я])|[\s.,!–—-]/g, '');
  if (!mark && !bare) return { kind: 'help' };
  if (!dates.length) return checked('mark', [today], today);
  // «Начались вчера» means they are still going on.
  const started = dates.length === 1 && (open || /начал|приш|пошл/.test(text));
  return checked('mark', started && Temporal.PlainDate.compare(dates[0], today) <= 0 ? dateRange(dates[0], today) : dates, today);
}

function plural(count: number, one: string, few: string, many: string) {
  const form = new Intl.PluralRules('ru').select(count);
  return `${count} ${form === 'one' ? one : form === 'few' ? few : many}`;
}
const days = (count: number) => plural(count, 'день', 'дня', 'дней');
const longDate = (date: PlainDate) => date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });

function describeDates(values: string[]) {
  const runs: { first: PlainDate; last: PlainDate }[] = [];
  for (const value of values.toSorted()) {
    const date = Temporal.PlainDate.from(value);
    const run = runs.at(-1);
    if (run?.last.add({ days: 1 }).equals(date)) run.last = date; else runs.push({ first: date, last: date });
  }
  return runs.map(({ first, last }) => first.equals(last) ? longDate(first)
    : first.month === last.month && first.year === last.year ? `${first.day}–${longDate(last)}` : `${longDate(first)} – ${longDate(last)}`).join(', ');
}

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
      `Сдвиг на несколько дней бывает из-за стресса, перелётов и недосыпа.${advice}\nЕсли уже начались, отметь их в трекере.\n\n${cycleAdvice(status.phase, status.phaseDay)}`;
  }
  const { title, text } = symptoms[status.phase];
  const lead = status.phase !== 'pms' ? ''
    : status.phaseDay === 1 ? 'Вера, по прогнозу начался ПМС. Можешь начинать психовать на пустом месте.\n\n'
      : 'Напоминаю: это не люди ебнулись, это у тебя бушуют гормоны.\n\n';
  return `${lead}${heading}\n\n${title}\n${text}\n\n${cycleAdvice(status.phase, status.phaseDay)}\n\nСледующие месячные примерно ${longDate(status.next)}, через ${days(status.daysToNext)}.`;
}

export async function readCycleStatus(date: PlainDate) {
  const { rows } = await pool.query<{ date: string }>(`
    SELECT to_char(recorded_on, 'YYYY-MM-DD') AS date FROM planner_cycle_day WHERE recorded_on <= $1 ORDER BY recorded_on
  `, [date.toString()]);
  return cycleStatus(rows.map(row => row.date), date);
}

/** Returns only the dates that actually changed, so undo never touches older marks. */
async function setMarks(client: PoolClient, marked: boolean, dates: string[]) {
  const { rows } = await client.query<{ date: string }>(marked
    ? `INSERT INTO planner_cycle_day(recorded_on) SELECT unnest($1::date[]) ON CONFLICT DO NOTHING RETURNING to_char(recorded_on,'YYYY-MM-DD') AS date`
    : `DELETE FROM planner_cycle_day WHERE recorded_on = ANY($1::date[]) RETURNING to_char(recorded_on,'YYYY-MM-DD') AS date`, [dates]);
  return rows.map(row => row.date);
}

export async function undoCycle(client: PoolClient, action: CycleAction) {
  await setMarks(client, !action.marked, action.dates);
}

const examples = 'Могу отметить или снять месячные. Например: «месячные начались вчера», «месячные закончились», «отметь месячные с 20 по 23 декабря», «сними месячные за сегодня».';

export async function executeCycleCommand(update: number, intent: CycleIntent, today: PlainDate): Promise<Answer> {
  if (intent.kind === 'help') return { text: examples };
  if (intent.kind === 'status') {
    const status = await readCycleStatus(today);
    return { text: status ? cycleMessage(status) : 'Пока нет отметок о месячных. Напиши, когда они начались.' };
  }
  if (intent.kind === 'end') {
    const { last } = intent;
    const { rows } = await pool.query<{ date: string }>(`
      SELECT to_char(recorded_on,'YYYY-MM-DD') AS date FROM planner_cycle_day WHERE recorded_on <= $1 ORDER BY recorded_on DESC LIMIT ${maxDays}
    `, [last.toString()]);
    let first = rows[0] && Temporal.PlainDate.from(rows[0].date);
    if (!first || first.until(last).days >= maxDays) return { text: 'Не вижу, когда они начались. Напиши, например: «месячные с 20 по 23 декабря».' };
    for (const row of rows) if (Temporal.PlainDate.from(row.date).equals(first.subtract({ days: 1 }))) first = Temporal.PlainDate.from(row.date);
    return executeCycleCommand(update, checked('mark', dateRange(first, last), today), today);
  }
  if (intent.problem === 'future') return { text: 'Отмечать можно только сегодня и прошедшие дни.' };
  if (intent.problem === 'long') return { text: `За раз могу изменить не больше ${maxDays} дней. Уточни первый и последний день.`, clarify: true };
  if (intent.problem) return { text: intent.kind === 'mark' ? 'За какие дни отметить?' : 'За какие дни снять отметку?', clarify: true };
  const marked = intent.kind === 'mark';
  return calendarWrite(async client => {
    const previous = await client.query<{ result: Answer | null }>('SELECT result FROM planner_telegram_command WHERE update_id=$1', [update]);
    if (previous.rows[0]?.result) return previous.rows[0].result;
    const wanted = intent.dates.map(date => date.toString());
    const changed = await setMarks(client, marked, wanted);
    if (!changed.length) return { text: `${describeDates(wanted)}: ${marked ? 'месячные уже отмечены.' : 'отметки о месячных и так нет.'}` };
    const result: Answer = {
      text: `${marked ? '🩸 Отметила месячные' : 'Сняла отметку о месячных'}: ${describeDates(changed)}.`,
      buttons: [{ text: 'Отменить действие', callback_data: 'undo:' + update }],
    };
    const action: CycleAction = { kind: 'cycle', marked, dates: changed };
    await client.query("INSERT INTO planner_telegram_command (update_id,action,state,result) VALUES ($1,$2,'saved',$3)", [update, action, result]);
    return result;
  });
}
