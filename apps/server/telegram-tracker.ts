import { Temporal } from '@js-temporal/polyfill';
import { today } from '../../packages/domain/calendar.js';
import { transaction, pool } from './db.js';
import { mentions } from './telegram-intent.js';
import { markHabit } from './goal-activity.js';
import type { Answer, Button } from './telegram-calendar.js';

type Habit = { id: string; title: string; emoji: string | null; done: boolean; filled: boolean };

async function readDay(date: string) {
  const [habits, daily, emotions] = await Promise.all([
    pool.query<Habit>(`
      SELECT g.id, g.title, g.emoji, coalesce(a.status='done', false) AS done, a.id IS NOT NULL AS filled
      FROM planner_goal g LEFT JOIN planner_goal_activity a ON a.goal_id=g.id AND a.recorded_on=$1 AND a.kind='habit'
      WHERE g.kind='habit' AND g.starts_on <= $1 AND (g.stops_on IS NULL OR g.stops_on > $1)
      ORDER BY g.starts_on, g.title, g.id`, [date]),
    pool.query<{ title: string; emoji: string | null; automatic: boolean }>(`
      SELECT g.title, g.emoji, EXISTS (SELECT 1 FROM planner_goal_health_link l WHERE l.goal_id=g.id) AS automatic
      FROM planner_goal g WHERE g.kind='daily' AND g.starts_on <= $1 AND (g.stops_on IS NULL OR g.stops_on > $1)
        AND NOT EXISTS (SELECT 1 FROM planner_goal_activity a WHERE a.goal_id=g.id AND a.recorded_on=$1)
        AND NOT EXISTS (SELECT 1 FROM planner_goal_health_step h WHERE h.goal_id=g.id AND h.recorded_on=$1)
      ORDER BY g.starts_on, g.title`, [date]),
    pool.query<{ emotions: string[] }>('SELECT emotions FROM planner_emotion_day WHERE recorded_on=$1', [date]),
  ]);
  return { habits: habits.rows, daily: daily.rows, emotions: emotions.rows[0]?.emotions ?? [] };
}
type Day = Awaited<ReturnType<typeof readDay>>;

const secureOrigin = () => process.env.PLANNER_ORIGIN?.startsWith('https://') ? process.env.PLANNER_ORIGIN : undefined;

/** Telegram opens Mini Apps only over HTTPS, so there is no button in local runs. */
export function emotionsUrl(date?: string) {
  const origin = secureOrigin();
  return origin && `${origin}/calendar/emotions${date ? '?date=' + date : ''}`;
}

export function todoUrl() {
  const origin = secureOrigin();
  return origin && origin + '/calendar/todo';
}

function keyboard(date: string, habits: Habit[], emotions: boolean): Button[][] {
  const rows: Button[][] = habits.map(habit => [{
    text: `${habit.done ? '✅' : '⬜️'} ${habit.emoji ? habit.emoji + ' ' : ''}${habit.title}`, callback_data: `habit:${date}:${habit.id}`,
  }]);
  const url = emotionsUrl(date);
  if (emotions && url) rows.push([{ text: '💛 Отметить эмоции', web_app: { url } }]);
  const origin = secureOrigin();
  if (origin) rows.push([{ text: 'Открыть трекер', url: origin + '/tracker' }]);
  return rows;
}

function questions(date: string, day: Day): Answer | null {
  const habits = day.habits.filter(habit => !habit.filled);
  const mood = !day.emotions.length;
  if (!habits.length && !mood && day.daily.every(goal => goal.automatic)) return null;
  const lines = ['Вечерняя отметка. Осталось заполнить за сегодня:'];
  if (habits.length) lines.push('', 'Что из этого сделала? Нажми, чтобы отметить.');
  if (mood) lines.push('', 'Какие эмоции были сегодня?');
  if (day.daily.length) lines.push('', ...day.daily.map(goal => `${goal.emoji ? goal.emoji + ' ' : ''}${goal.title}: ` +
    (goal.automatic ? 'данные из Apple Health ещё не пришли.' : 'нет записи, внеси её в трекере.')));
  return { text: lines.join('\n'), keyboard: keyboard(date, habits, mood) };
}

/** Asks only about trackers that are still empty for the date. Returns null when nothing is left. */
export async function trackerQuestions(date: string) {
  return questions(date, await readDay(date));
}

/** Marks the habit she named. The buttons stay under the answer, so a wrong guess is undone with one tap. */
export async function markNamedHabit(title: string | null, date: string): Promise<Answer> {
  const current = today();
  const day = Temporal.PlainDate.from(date);
  if (day.until(current).days < 0) return { text: 'Заранее отметить не могу, только сегодня и прошедшие дни.' };
  if (day.until(current).days > 7) return { text: 'Отметить могу только за последнюю неделю.' };
  const { habits } = await readDay(date);
  const found = title ? habits.filter(habit => mentions(habit.title, title) || mentions(title, habit.title)) : [];
  if (found.length !== 1) return { text: habits.length ? 'Какую привычку отметить?' : 'Привычек на этот день нет.', keyboard: keyboard(date, habits, false) };
  await transaction(client => markHabit(client, found[0].id, date, true));
  return { text: `Отметила: ${found[0].emoji ? found[0].emoji + ' ' : ''}${found[0].title}.`, keyboard: keyboard(date, [{ ...found[0], done: true }], false) };
}

export const trackerButton = /^habit:(\d{4}-\d{2}-\d{2}):([a-f0-9-]{36})$/;

/** Toggles a habit and returns the refreshed keyboard for the same buttons, or null when the button is stale. */
export async function toggleHabit(data: string, shown: string[], emotions: boolean): Promise<Button[][] | null> {
  const [, date, id] = trackerButton.exec(data) ?? [];
  const current = today();
  // The evening message can still be answered later, for up to a week.
  if (!id || date > current.toString() || Temporal.PlainDate.from(date).until(current).days > 7) return null;
  const habit = (await readDay(date)).habits.find(item => item.id === id);
  if (!habit) return null;
  await transaction(client => markHabit(client, id, date, !habit.done));
  const { habits } = await readDay(date);
  return keyboard(date, habits.filter(item => shown.includes(`habit:${date}:${item.id}`)), emotions);
}
