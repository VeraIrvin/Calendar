import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Temporal } from '@js-temporal/polyfill';
import { day, month } from '../../packages/domain/calendar.js';
import { annualTarget, goalProgress, goalWrite, goalYear, moneyProgress } from '../../packages/domain/goals.js';
import type { Goal, GoalFact, GoalTarget, StepsGoal, WeeklyHabit } from '../../packages/domain/goals.js';
import { pool, transaction } from './db.js';
import { registerGoalActivity } from './goal-activity.js';
import { registerHealthManagement } from './health-steps.js';

const create = goalWrite.safeExtend({ id: z.uuid(), year: goalYear });
const update = goalWrite.safeExtend({ version: z.number().int().positive() });
const identifier = z.object({ id: z.uuid() });
const yearQuery = z.string().regex(/^\d{4}$/).transform(Number).pipe(goalYear);
const stepsQuery = z.object({ year: yearQuery }).strict();
const periodQuery = z.object({
  year: yearQuery.optional(), month: month.optional(), date: day.optional(),
}).strict().refine(value => !!value.month !== !!value.year);
const tracking = z.object({ version: z.number().int().positive(), stopsOn: day.nullable() }).strict();
const habitWeek = z.object({ week: day }).strict();
const columns = `g.id, g.year, g.version, g.title, g.kind, g.color, g.emoji, g.unit, g.routine,
  to_char(g.starts_on, 'YYYY-MM-DD') AS "startsOn",
  to_char(g.stops_on, 'YYYY-MM-DD') AS "stopsOn",
  (SELECT jsonb_build_object('lastSync', last_sync) FROM planner_goal_health_link WHERE goal_id=g.id) AS health,
  coalesce((
    SELECT jsonb_agg(jsonb_build_object('period', t.period, 'from', to_char(t.effective_on, 'YYYY-MM-DD'),
      'amount', t.amount::text) ORDER BY t.effective_on, t.period)
    FROM planner_goal_target t WHERE t.goal_id = g.id
  ), '[]') AS targets`;

const invalid = (reply: FastifyReply, message = 'Проверь поля цели и попробуй снова.') => reply.code(400).send({ message });
const conflict = (reply: FastifyReply) => reply.code(409).send({ message: 'Цель уже изменилась. Открой её заново.' });

async function writeTarget(client: PoolClient, id: string, target: GoalTarget) {
  await client.query(`
    INSERT INTO planner_goal_target(goal_id, period, effective_on, amount) VALUES ($1,$2,$3,$4)
    ON CONFLICT (goal_id, period, effective_on) DO UPDATE SET amount=EXCLUDED.amount
  `, [id, target.period, target.from, target.amount]);
}

async function readGoalFacts(client: PoolClient, ids: string[], first: string, last: string) {
  const { rows: facts } = await client.query<GoalFact>(`
    SELECT goal_id AS id, to_char(recorded_on,'YYYY-MM-DD') AS date,
      sum(amount)::numeric(24,2)::text AS amount, coalesce(bool_or(status='done'),false) AS done
    FROM (
      SELECT goal_id, recorded_on, status, amount FROM planner_goal_activity
      WHERE goal_id = ANY($1::uuid[]) AND recorded_on BETWEEN $2 AND $3
      UNION ALL
      SELECT h.goal_id, h.recorded_on, NULL, h.steps FROM planner_goal_health_step h
      WHERE h.goal_id = ANY($1::uuid[]) AND h.recorded_on BETWEEN $2 AND $3
        AND NOT EXISTS (SELECT 1 FROM planner_goal_activity a
          WHERE a.goal_id=h.goal_id AND a.recorded_on=h.recorded_on AND a.kind='daily')
    ) facts GROUP BY goal_id, recorded_on ORDER BY recorded_on
  `, [ids, first, last]);
  const byGoal = new Map<string, GoalFact[]>();
  for (const fact of facts) {
    const group = byGoal.get(fact.id) ?? [];
    group.push(fact);
    byGoal.set(fact.id, group);
  }
  return byGoal;
}

export async function registerGoals(app: FastifyInstance, currentDay: () => Temporal.PlainDate) {
  app.get('/goals/catalog', async () => {
    const { rows } = await pool.query<Goal>(
      `SELECT ${columns} FROM planner_goal g ORDER BY g.starts_on, g.title, g.id`);
    return { goals: rows };
  });

  app.get('/goals/steps', async (request, reply) => {
    const query = stepsQuery.safeParse(request.query);
    if (!query.success) return invalid(reply, 'Выбери год.');
    const first = `${query.data.year}-01-01`;
    const last = `${query.data.year}-12-31`;
    const today = currentDay().toString();
    return transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows } = await client.query<Goal>(`SELECT ${columns} FROM planner_goal g
        WHERE g.kind='daily' AND g.starts_on <= $2 AND (g.stops_on IS NULL OR g.stops_on > $1)
        ORDER BY g.starts_on, g.title, g.id`, [first, last]);
      const byGoal = await readGoalFacts(client, rows.map(goal => goal.id), first, today < last ? today : last);
      const goals: StepsGoal[] = rows.map(goal => {
        const { id, title, startsOn, stopsOn, targets } = goal;
        const facts = byGoal.get(id) ?? [];
        return {
          id, title, startsOn, stopsOn,
          targets: targets.filter(target => target.period === 'day' && target.from <= last),
          days: Object.fromEntries(facts.flatMap(({ date, amount }) => amount === null ? [] : [[date, Number(amount)]])),
          annual: goalProgress(goal, facts, first, last, today).amount ?? 0,
        };
      });
      return { goals };
    });
  });

  app.get('/goals/habits', async (request, reply) => {
    const query = habitWeek.safeParse(request.query);
    if (!query.success) return invalid(reply, 'Выбери неделю.');
    const first = Temporal.PlainDate.from(query.data.week);
    const last = first.add({ days: 6 });
    if (first.dayOfWeek !== 1 || last.year < 1900 || first.year > 9999) return invalid(reply, 'Укажи понедельник недели.');
    const { rows } = await pool.query<WeeklyHabit>(`
      SELECT g.id, g.title, g.color, to_char(g.starts_on,'YYYY-MM-DD') AS "startsOn",
        to_char(g.stops_on,'YYYY-MM-DD') AS "stopsOn",
        coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', a.id, 'version', a.version, 'date', to_char(a.recorded_on,'YYYY-MM-DD'), 'kind', a.kind, 'status', a.status
        ) ORDER BY a.recorded_on) FROM planner_goal_activity a
          WHERE a.goal_id=g.id AND a.kind='habit' AND a.recorded_on BETWEEN $1 AND $2), '[]') AS marks
      FROM planner_goal g WHERE g.kind='habit' AND g.starts_on <= $2 AND (g.stops_on IS NULL OR g.stops_on > $1)
      ORDER BY g.starts_on, g.id
    `, [first.toString(), last.year > 9999 ? '9999-12-31' : last.toString()]);
    return { habits: rows };
  });

  app.get('/goals', async (request, reply) => {
    const query = periodQuery.safeParse(request.query);
    if (!query.success) return invalid(reply, 'Выбери месяц или год.');
    const { month, year = Number(month?.slice(0, 4)), date } = query.data;
    if (!goalYear.safeParse(year).success) return invalid(reply, 'Проверь год.');
    const first = `${year}-01-01`;
    const last = `${year}-12-31`;
    const actualDate = currentDay().toString();
    return transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows } = await client.query<Goal>(`SELECT ${columns},
          (SELECT jsonb_build_object('id', a.id, 'version', a.version, 'status', a.status)
           FROM planner_goal_activity a WHERE a.goal_id=g.id AND a.recorded_on=$3 AND a.kind='habit') AS "dayActivity",
          coalesce(
            (SELECT a.amount FROM planner_goal_activity a WHERE a.goal_id=g.id AND a.recorded_on=$3 AND a.kind='daily'),
            (SELECT steps FROM planner_goal_health_step WHERE goal_id=g.id AND recorded_on=$3)
          )::double precision AS steps
        FROM planner_goal g WHERE g.starts_on <= $2 AND (g.stops_on IS NULL OR g.stops_on > $1)
        ORDER BY g.starts_on, g.title, g.id`, [first, last, date ?? null]);
      if (!month) return { goals: rows };
      const monthStart = Temporal.PlainDate.from(month + '-01');
      const monthEnd = monthStart.with({ day: monthStart.daysInMonth }).toString();
      const byGoal = await readGoalFacts(client, rows.map(goal => goal.id), first, last);
      return {
        goals: rows.filter(goal => goal.startsOn <= monthEnd && (!goal.stopsOn || goal.stopsOn > monthStart.toString()))
          .map(goal => ({ ...goal, progress: goalProgress(goal, byGoal.get(goal.id) ?? [], monthStart.toString(), monthEnd, actualDate) })),
        annual: rows.map(goal => ({
          id: goal.id, title: goal.title, kind: goal.kind, color: goal.color, unit: goal.unit,
          ...goalProgress(goal, byGoal.get(goal.id) ?? [], first, last, actualDate),
          target: annualTarget(goal, first, last, actualDate),
        })),
        money: rows.filter(goal => goal.kind === 'entries')
          .map(goal => moneyProgress(goal, byGoal.get(goal.id) ?? [], year, actualDate)),
      };
    });
  });

  app.post('/goals', async (request, reply) => {
    const data = create.safeParse(request.body);
    if (!data.success) return invalid(reply, data.error.issues[0]?.message);
    const { id, year, goal, target } = data.data;
    if (goal.kind === 'emotion') return invalid(reply, 'Тип цели «Эмоции» больше недоступен.');
    if (Number(goal.startsOn.slice(0, 4)) !== year) return invalid(reply, 'Дата начала должна быть в выбранном году.');
    const result = await transaction(async client => {
      const { rowCount } = await client.query(`
        INSERT INTO planner_goal(id, year, title, kind, starts_on, color, emoji, unit, routine)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING
      `, [id, year, goal.title, goal.kind, goal.startsOn, goal.color, goal.emoji, goal.unit, goal.routine]);
      if (rowCount && target) await writeTarget(client, id, target);
      const { rows: [saved] } = await client.query<Goal>(`SELECT ${columns} FROM planner_goal g WHERE g.id=$1`, [id]);
      return { created: !!rowCount, goal: saved };
    });
    return reply.code(result.created ? 201 : 200).send(result.goal);
  });

  app.put('/goals/:id', async (request, reply) => {
    const params = identifier.safeParse(request.params);
    const data = update.safeParse(request.body);
    if (!params.success || !data.success) return invalid(reply, data.error?.issues[0]?.message);
    const { id } = params.data;
    const { goal, target, version } = data.data;
    const result = await transaction(async client => {
      const { rows: [current] } = await client.query<Pick<Goal, 'year' | 'version' | 'kind' | 'startsOn' | 'stopsOn'>>(
        `SELECT year, version, kind, to_char(starts_on,'YYYY-MM-DD') AS "startsOn", to_char(stops_on,'YYYY-MM-DD') AS "stopsOn" FROM planner_goal WHERE id=$1 FOR UPDATE`, [id]);
      if (!current || current.version !== version) return { status: 'conflict' } as const;
      if (goal.kind === 'emotion' && current.kind !== 'emotion') return { status: 'emotion' } as const;
      if (Number(goal.startsOn.slice(0, 4)) !== current.year) return { status: 'year' } as const;
      if (current.stopsOn && (goal.startsOn >= current.stopsOn || (target && target.from >= current.stopsOn))) return { status: 'stopped' } as const;
      const { rows: [history] } = await client.query<{ firstTarget: string | null; firstRecord: string | null; firstTrackedRecord: string | null; linked: boolean }>(`
        SELECT (
          SELECT to_char(min(effective_on), 'YYYY-MM-DD') FROM planner_goal_target WHERE goal_id=$1
        ) AS "firstTarget", to_char(least(
          (SELECT min(recorded_on) FROM planner_goal_activity WHERE goal_id=$1),
          (SELECT min(recorded_on) FROM planner_goal_health_step WHERE goal_id=$1)
        ), 'YYYY-MM-DD') AS "firstRecord", (
          SELECT to_char(min(recorded_on), 'YYYY-MM-DD') FROM planner_goal_activity
          WHERE goal_id=$1 AND recorded_on >= $2
        ) AS "firstTrackedRecord",
        EXISTS(SELECT 1 FROM planner_goal_health_link WHERE goal_id=$1) AS linked
      `, [id, current.startsOn]);
      if (history.firstTarget && history.firstTarget < goal.startsOn) return { status: 'targetDate' } as const;
      const firstRecord = current.kind === 'entries' ? history.firstTrackedRecord : history.firstRecord;
      if (firstRecord && firstRecord < goal.startsOn) return { status: 'recordDate' } as const;
      if (history.firstRecord && current.kind !== goal.kind) return { status: 'kind' } as const;
      if (history.linked && current.kind !== goal.kind) return { status: 'health' } as const;
      await client.query(`
        UPDATE planner_goal SET title=$2, kind=$3, starts_on=$4, color=$5, emoji=$6, unit=$7, routine=$8, version=version+1
        WHERE id=$1
      `, [id, goal.title, goal.kind, goal.startsOn, goal.color, goal.emoji, goal.unit, goal.routine]);
      if (target) await writeTarget(client, id, target);
      const { rows: [saved] } = await client.query<Goal>(`SELECT ${columns} FROM planner_goal g WHERE g.id=$1`, [id]);
      return { status: 'saved', goal: saved } as const;
    });
    if (result.status === 'conflict') return conflict(reply);
    if (result.status === 'emotion') return invalid(reply, 'Тип цели «Эмоции» больше недоступен.');
    if (result.status === 'year') return invalid(reply, 'Дата начала должна быть в году цели.');
    if (result.status === 'targetDate') return invalid(reply, 'Дата начала не может быть позже первой сохранённой нормы.');
    if (result.status === 'recordDate') return invalid(reply, 'Дата начала не может быть позже первой записи.');
    if (result.status === 'kind') return invalid(reply, 'У цели уже есть записи. Для другого способа учёта создай новую цель.');
    if (result.status === 'health') return invalid(reply, 'Сначала отключи Apple Health для этой цели.');
    if (result.status === 'stopped') return invalid(reply, 'Дата должна быть до завершения отслеживания.');
    return result.goal;
  });
  app.patch('/goals/:id/tracking', async (request, reply) => {
    const params = identifier.safeParse(request.params);
    const body = tracking.safeParse(request.body);
    if (!params.success || !body.success) return invalid(reply);
    const { id } = params.data;
    const { version, stopsOn } = body.data;
    const result = await transaction(async client => {
      const { rows: [goal] } = await client.query<{ version: number; startsOn: string }>(
        `SELECT version, to_char(starts_on,'YYYY-MM-DD') AS "startsOn" FROM planner_goal WHERE id=$1 FOR UPDATE`, [id]);
      if (!goal || goal.version !== version) return 'conflict';
      if (stopsOn && stopsOn <= goal.startsOn) return 'date';
      if (stopsOn) {
        const { rows: [history] } = await client.query<{ later: boolean }>(`
          SELECT EXISTS(SELECT 1 FROM planner_goal_activity WHERE goal_id=$1 AND recorded_on >= $2
            UNION ALL SELECT 1 FROM planner_goal_health_step WHERE goal_id=$1 AND recorded_on >= $2) AS later
        `, [id, stopsOn]);
        if (history.later) return 'records';
      }
      await client.query('UPDATE planner_goal SET stops_on=$2, version=version+1 WHERE id=$1', [id, stopsOn]);
      return 'changed';
    });
    if (result === 'conflict') return conflict(reply);
    if (result === 'date') return invalid(reply, 'Выбери последний день отслеживания после начала цели или в день начала.');
    if (result === 'records') return invalid(reply, 'Есть записи на более поздние даты. Выбери последний день после них.');
    return reply.code(204).send();
  });
  await registerGoalActivity(app, currentDay);
  await registerHealthManagement(app);
}
