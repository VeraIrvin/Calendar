import { Temporal } from '@js-temporal/polyfill';
import { today } from '../../packages/domain/calendar.js';
import { moods } from '../../packages/domain/emotions.js';
import { transaction, pool } from './db.js';
import { markHabit } from './goal-activity.js';
import type { Answer, Button } from './telegram-calendar.js';

const moodEmoji: Record<typeof moods[number]['id'], string> = { joy: '😊', anger: '😡', sadness: '😢', fear: '😨', love: '🥰' };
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

function keyboard(date: string, habits: Habit[], emotions: string[] | null): Button[][] {
  const rows: Button[][] = habits.map(habit => [{
    text: `${habit.done ? '✅' : '⬜️'} ${habit.emoji ? habit.emoji + ' ' : ''}${habit.title}`, callback_data: `habit:${date}:${habit.id}`,
  }]);
  if (emotions) {
    const buttons = moods.map(mood => ({
      text: `${emotions.includes(mood.label) ? '✅ ' : ''}${moodEmoji[mood.id]} ${mood.label}`, callback_data: `mood:${date}:${mood.id}`,
    }));
    rows.push(buttons.slice(0, 3), buttons.slice(3));
  }
  const origin = process.env.PLANNER_ORIGIN;
  if (origin?.startsWith('https://')) rows.push([{ text: 'Открыть трекер', url: origin + '/tracker' }]);
  return rows;
}

function questions(date: string, day: Day): Answer | null {
  const habits = day.habits.filter(habit => !habit.filled);
  const mood = !day.emotions.length;
  if (!habits.length && !mood && day.daily.every(goal => goal.automatic)) return null;
  const lines = ['Вечерняя отметка. Осталось заполнить за сегодня:'];
  if (habits.length) lines.push('', 'Что из этого сделала? Нажми, чтобы отметить.');
  if (mood) lines.push('', 'Какие эмоции были сегодня? Можно выбрать несколько.');
  if (day.daily.length) lines.push('', ...day.daily.map(goal => `${goal.emoji ? goal.emoji + ' ' : ''}${goal.title}: ` +
    (goal.automatic ? 'данные из Apple Health ещё не пришли.' : 'нет записи, внеси её в трекере.')));
  return { text: lines.join('\n'), keyboard: keyboard(date, habits, mood ? day.emotions : null) };
}

/** Asks only about trackers that are still empty for the date. Returns null when nothing is left. */
export async function trackerQuestions(date: string) {
  return questions(date, await readDay(date));
}

export const trackerButton = /^(habit|mood):(\d{4}-\d{2}-\d{2}):([a-z0-9-]{1,36})$/;

/** Toggles a mark and returns the refreshed keyboard for the same set of buttons, or null when the button is stale. */
export async function toggleTracker(data: string, shown: string[]): Promise<Button[][] | null> {
  const [, kind, date, id] = trackerButton.exec(data) ?? [];
  const current = today();
  // The evening message can still be answered later, for up to a week.
  if (!kind || date > current.toString() || Temporal.PlainDate.from(date).until(current).days > 7) return null;
  const day = await readDay(date);
  if (kind === 'habit') {
    const habit = day.habits.find(item => item.id === id);
    if (!habit) return null;
    await transaction(client => markHabit(client, id, date, !habit.done));
  } else {
    const mood = moods.find(item => item.id === id);
    if (!mood) return null;
    await transaction(async client => {
      await client.query("INSERT INTO planner_emotion_day(recorded_on, emotions, version) VALUES ($1,'{}',1) ON CONFLICT DO NOTHING", [date]);
      await client.query(`UPDATE planner_emotion_day SET version=version+1, emotions=CASE WHEN $2 = ANY(emotions)
        THEN array_remove(emotions,$2) ELSE array_append(emotions,$2) END WHERE recorded_on=$1`, [date, mood.label]);
    });
  }
  const fresh = await readDay(date);
  return keyboard(date, fresh.habits.filter(habit => shown.includes(`habit:${date}:${habit.id}`)),
    shown.some(item => item.startsWith('mood:')) ? fresh.emotions : null);
}
