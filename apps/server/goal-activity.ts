import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day, mondayOf, month } from '../../packages/domain/calendar.js';
import { activeGoalOn, activityInput } from '../../packages/domain/goals.js';
import type { ActivityInput, Goal, GoalActivity, HabitMark } from '../../packages/domain/goals.js';
import { pool, transaction } from './db.js';

const goalParams = z.object({ id: z.uuid() });
const recordParams = goalParams.extend({ record: z.uuid() });
const version = z.number().int().positive();
const addInput = z.object({ id: z.uuid(), activity: activityInput, correction: z.literal(true).optional() }).strict();
const changeInput = z.object({ version, activity: activityInput }).strict();
const removeInput = z.object({ version }).strict();
const gardenDate = goalParams.extend({ date: day });
const gardenInput = z.object({ done: z.boolean() }).strict();
const queryInput = z.object({ month }).strict();
const route = '/goals/:id/activity';
const invalid = (reply: FastifyReply, message = 'Проверь данные записи.') => reply.code(400).send({ message });
const missing = (reply: FastifyReply) => reply.code(404).send({ message: 'Цель не найдена.' });
const conflict = (reply: FastifyReply) => reply.code(409).send({ message: 'Запись уже изменилась. Проверь историю.' });

async function lockGoal(client: PoolClient, id: string) {
  const { rows: [goal] } = await client.query<Pick<Goal, 'kind' | 'startsOn' | 'stopsOn'>>(`
    SELECT kind, to_char(starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(stops_on,'YYYY-MM-DD') AS "stopsOn"
    FROM planner_goal WHERE id=$1 FOR UPDATE`, [id]);
  return goal;
}

function activityError(goal: Pick<Goal, 'kind' | 'startsOn' | 'stopsOn'>, activity: ActivityInput) {
  if (goal.kind !== activity.kind) return 'Способ записи изменился. Открой цель заново.';
  if (!activeGoalOn(goal, activity.date)) return 'Дата должна попадать в период отслеживания цели.';
}

export async function markHabit(client: PoolClient, id: string, date: string, done: boolean): Promise<HabitMark | null> {
  if (!done) {
    await client.query("DELETE FROM planner_goal_activity WHERE goal_id=$1 AND recorded_on=$2 AND kind='habit'", [id, date]);
    return null;
  }
  const { rows: [mark] } = await client.query<HabitMark>(`
    INSERT INTO planner_goal_activity(id, goal_id, kind, recorded_on, status)
    VALUES (gen_random_uuid(),$1,'habit',$2,'done')
    ON CONFLICT (goal_id, recorded_on) WHERE kind <> 'entries'
    DO UPDATE SET status='done', version=planner_goal_activity.version +
      CASE WHEN planner_goal_activity.status='done' THEN 0 ELSE 1 END
    RETURNING id, version, kind, status, to_char(recorded_on,'YYYY-MM-DD') AS date
  `, [id, date]);
  return mark;
}

export async function registerGoalActivity(app: FastifyInstance, currentDay: () => Temporal.PlainDate) {
  app.put('/goals/:id/habits/:date', async (request, reply) => {
    const params = gardenDate.safeParse(request.params);
    const input = gardenInput.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { id, date } = params.data;
    const result = await transaction(async client => {
      const goal = await lockGoal(client, id);
      if (!goal || goal.kind !== 'habit') return { status: 'missing' } as const;
      if (!mondayOf(Temporal.PlainDate.from(date)).equals(mondayOf(currentDay()))) return { status: 'closed' } as const;
      if (!activeGoalOn(goal, date)) return { status: 'inactive' } as const;
      const mark = await markHabit(client, id, date, input.data.done);
      return { status: 'saved', mark } as const;
    });
    if (result.status === 'missing') return missing(reply);
    if (result.status === 'closed') return reply.code(409).send({ message: 'Отметки можно менять только в текущей неделе.' });
    if (result.status === 'inactive') return invalid(reply, 'Дата должна попадать в период отслеживания привычки.');
    return { mark: result.mark };
  });

  app.get(route, async (request, reply) => {
    const params = goalParams.safeParse(request.params);
    const query = queryInput.safeParse(request.query);
    if (!params.success || !query.success) return invalid(reply);
    const { rows: [activity] } = await pool.query<GoalActivity>(`
      SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', a.id, 'version', a.version, 'date', to_char(a.recorded_on,'YYYY-MM-DD'),
        'kind', a.kind, 'status', a.status, 'amount', a.amount::text
      )) ORDER BY a.recorded_on DESC, a.created_at DESC, a.id) FILTER (WHERE a.in_month), '[]') AS records,
      jsonb_build_object(
        'amount', (sum(a.amount) FILTER (WHERE a.in_month))::text,
        'done', count(*) FILTER (WHERE a.in_month AND a.status='done'),
        'skipped', count(*) FILTER (WHERE a.in_month AND a.status='skipped')
      ) AS month,
      jsonb_build_object(
        'amount', sum(a.amount)::text, 'done', count(*) FILTER (WHERE a.status='done'),
        'skipped', count(*) FILTER (WHERE a.status='skipped')
      ) AS year
      FROM planner_goal g LEFT JOIN LATERAL (
        SELECT *, recorded_on >= $2::date AND recorded_on < $2::date + interval '1 month' AS in_month
        FROM planner_goal_activity WHERE goal_id=g.id AND recorded_on BETWEEN make_date($3,1,1) AND make_date($3,12,31)
      ) a ON true WHERE g.id=$1 AND g.starts_on <= make_date($3,12,31)
        AND (g.stops_on IS NULL OR g.stops_on > make_date($3,1,1))
      GROUP BY g.id
    `, [params.data.id, query.data.month + '-01', Number(query.data.month.slice(0, 4))]);
    return activity ?? missing(reply);
  });

  app.post(route, async (request, reply) => {
    const params = goalParams.safeParse(request.params);
    const input = addInput.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply, input.error?.issues[0]?.message);
    const goalId = params.data.id;
    const { id, activity, correction } = input.data;
    const result = await transaction(async client => {
      const goal = await lockGoal(client, goalId);
      if (!goal) return { missing: true } as const;
      if (correction) {
        const first = activity.date.slice(0, 4) + '-01-01';
        const last = activity.date.slice(0, 4) + '-12-31';
        if (goal.kind !== 'entries' || activity.kind !== 'entries' ||
          activity.date.slice(0, 7) >= currentDay().toString().slice(0, 7) ||
          goal.startsOn > last || (goal.stopsOn && goal.stopsOn <= first)) {
          return { message: 'Выбери завершённый месяц из года, когда отслеживалась цель.' } as const;
        }
      } else {
        const message = activityError(goal, activity);
        if (message) return { message } as const;
      }
      const { rowCount } = await client.query(`
        INSERT INTO planner_goal_activity(id, goal_id, kind, recorded_on, status, amount)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING
      `, [id, goalId, activity.kind, activity.date, activity.kind === 'habit' ? activity.status : null,
        activity.kind === 'habit' ? null : activity.amount]);
      if (rowCount) return { created: true } as const;
      const replay = await client.query('SELECT 1 FROM planner_goal_activity WHERE id=$1 AND goal_id=$2', [id, goalId]);
      return { replay: !!replay.rowCount } as const;
    });
    if (result.missing) return missing(reply);
    if (result.message) return invalid(reply, result.message);
    if (result.created) return reply.code(201).send({ id });
    if (result.replay) return { id };
    return conflict(reply);
  });

  app.put(route + '/:record', async (request, reply) => {
    const params = recordParams.safeParse(request.params);
    const input = changeInput.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply, input.error?.issues[0]?.message);
    const { id, record } = params.data;
    const { activity, version } = input.data;
    const result = await transaction(async client => {
      const goal = await lockGoal(client, id);
      if (!goal) return { missing: true } as const;
      const message = activityError(goal, activity);
      if (message) return { message } as const;
      const { rowCount } = await client.query(`
        UPDATE planner_goal_activity AS existing
        SET recorded_on=$4, status=$5, amount=$6, version=existing.version+1
        WHERE existing.goal_id=$1 AND existing.id=$2 AND existing.version=$3 AND (
          existing.kind='entries' OR NOT EXISTS (
            SELECT 1 FROM planner_goal_activity other WHERE other.goal_id=$1 AND other.id<>$2 AND other.recorded_on=$4
          )
        )
      `, [id, record, version, activity.date, activity.kind === 'habit' ? activity.status : null,
        activity.kind === 'habit' ? null : activity.amount]);
      return { changed: !!rowCount } as const;
    });
    if (result.missing) return missing(reply);
    if (result.message) return invalid(reply, result.message);
    return result.changed ? reply.code(204).send() : conflict(reply);
  });

  app.delete(route + '/:record', async (request, reply) => {
    const params = recordParams.safeParse(request.params);
    const input = removeInput.safeParse(request.body);
    if (!params.success || !input.success) return invalid(reply);
    const { id, record } = params.data;
    const { rowCount } = await pool.query('DELETE FROM planner_goal_activity WHERE goal_id=$1 AND id=$2 AND version=$3',
      [id, record, input.data.version]);
    return rowCount ? reply.code(204).send() : conflict(reply);
  });
}
