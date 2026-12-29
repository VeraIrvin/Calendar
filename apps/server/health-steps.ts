import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { day } from '../../packages/domain/calendar.js';
import { activeGoalOn } from '../../packages/domain/goals.js';
import { duration } from '../../packages/domain/health.js';
import { pool, transaction } from './db.js';
import { dailyValues, deviceTotal, mergeSteps, pulseDays, sampleShape, savePulseDays, saveRestingPulse, shortcutInput } from './health-shortcut.js';
import { sleepNights } from './health-sleep.js';
import { pulseMetric, restingMetric, saveNight, savePulse, saveResting, saveSleep, sleepMetric } from './health-days.js';

export const healthEndpoint = '/integrations/apple-health/steps';
export const shortcutEndpoint = '/integrations/apple-health/shortcut';
const idParams = z.object({ id: z.uuid() });
const stepCount = z.number().int().min(0).max(2_147_483_647);
// Apple Health splits overlapping watch and phone samples, so a daily total can be fractional.
const exportedCount = z.number().min(0).max(2_147_483_647).transform(Math.round);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const stepMetric = z.object({
  name: z.literal('step_count'), units: z.literal('count'),
  data: z.array(z.object({ qty: exportedCount, date: z.string().regex(/^\d{4}-\d{2}-\d{2} 00:00:00 [+-]\d{4}$/) })).max(366),
}).strict();
const exportInput = z.object({ data: z.object({
  metrics: z.array(z.looseObject({ name: z.string() })).max(200),
}).strict() }).strict();
const directInput = z.object({ days: z.array(z.object({
  date: day, steps: stepCount, measuredAt: z.iso.datetime({ offset: true }),
}).strict()).min(1).max(366) }).strict();

const bearer = (header?: string) => /^Bearer ([\w-]{43})$/.exec(header?.trim() ?? '')?.[1];
type StepRow = { date: string; steps: number; measuredAt: string };

async function linkedGoal(client: PoolClient, token: string) {
  const { rows: [link] } = await client.query<{ id: string; startsOn: string; stopsOn: string | null }>(`
    SELECT g.id, to_char(g.starts_on,'YYYY-MM-DD') AS "startsOn", to_char(g.stops_on,'YYYY-MM-DD') AS "stopsOn"
    FROM planner_goal_health_link l JOIN planner_goal g ON g.id=l.goal_id
    WHERE l.digest=$1 FOR UPDATE OF g
  `, [digest(token)]);
  if (!link) return;
  const { rowCount: authorized } = await client.query(
    'SELECT 1 FROM planner_goal_health_link WHERE goal_id=$1 AND digest=$2 FOR UPDATE', [link.id, digest(token)]);
  return authorized ? link : undefined;
}

async function saveSteps(client: PoolClient, link: { id: string; startsOn: string; stopsOn: string | null }, rows: StepRow[], received: Temporal.Instant) {
  const applicable = rows.filter(row => activeGoalOn(link, row.date));
  if (!applicable.length) return 0;
  const { rowCount } = await client.query(`
    INSERT INTO planner_goal_health_step(goal_id, recorded_on, steps, measured_at)
    SELECT $1, days.recorded_on, days.steps, days.measured_at
    FROM unnest($2::date[], $3::integer[], $4::timestamptz[]) AS days(recorded_on, steps, measured_at)
    ON CONFLICT (goal_id, recorded_on) DO UPDATE SET steps=EXCLUDED.steps, measured_at=EXCLUDED.measured_at
    WHERE planner_goal_health_step.measured_at < EXCLUDED.measured_at
  `, [link.id, applicable.map(row => row.date), applicable.map(row => row.steps), applicable.map(row => row.measuredAt)]);
  await client.query('UPDATE planner_goal_health_link SET last_sync=greatest(last_sync,$2::timestamptz) WHERE goal_id=$1',
    [link.id, received.toString()]);
  return rowCount ?? 0;
}

export async function registerHealthManagement(app: FastifyInstance) {
  app.post('/goals/:id/apple-health', async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ message: 'Проверь цель.' });
    const { id } = params.data;
    const token = randomBytes(32).toString('base64url');
    const connected = await transaction(async client => {
      const { rows: [goal] } = await client.query<{ kind: string }>('SELECT kind FROM planner_goal WHERE id=$1 FOR UPDATE', [id]);
      if (goal?.kind !== 'daily') return false;
      await client.query(`
        INSERT INTO planner_goal_health_link(goal_id, digest) VALUES ($1,$2)
        ON CONFLICT (goal_id) DO UPDATE SET digest=EXCLUDED.digest
      `, [id, digest(token)]);
      return true;
    });
    if (!connected) return reply.code(400).send({ message: 'Apple Health подключается к цели с итогом за день.' });
    return reply.code(201).send({ token, endpoint: '/calendar/api/v1' + shortcutEndpoint });
  });

  app.delete('/goals/:id/apple-health', async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ message: 'Проверь цель.' });
    await pool.query('DELETE FROM planner_goal_health_link WHERE goal_id=$1', [params.data.id]);
    return reply.code(204).send();
  });
}

export async function registerHealthIngest(app: FastifyInstance) {
  app.post(healthEndpoint, { bodyLimit: 1_048_576 }, async (request, reply) => {
    const received = Temporal.Now.instant();
    const token = bearer(request.headers.authorization);
    if (!token) return reply.code(401).send({ message: 'Нужен ключ Apple Health.' });
    const direct = directInput.safeParse(request.body);
    const exportData = exportInput.safeParse(request.body);
    // Metrics the planner does not use are skipped.
    function read<Schema extends z.ZodType>(name: string, schema: Schema) {
      const metric = exportData.data?.data.metrics.find(item => item.name === name);
      return metric && schema.safeParse(metric);
    }
    const steps = read('step_count', stepMetric);
    const sleep = read('sleep_analysis', sleepMetric);
    const pulse = read('heart_rate', pulseMetric);
    const resting = read('resting_heart_rate', restingMetric);
    const parsed = [steps, sleep, pulse, resting];
    const errors = direct.success ? [] : [exportData, ...parsed].map(item => item?.error).filter(error => !!error);
    if (errors.length) {
      // Only the place of the mismatch is logged, never the health data itself.
      request.log.warn({ issues: errors.flatMap(error => error.issues.map(({ path, code }) => ({ path: path.join('.'), code }))).slice(0, 5) },
        'Apple Health export rejected');
    }
    // One unreadable metric must not hold back the others from the same export.
    if (!direct.success && !parsed.some(item => item?.success)) {
      return reply.code(400).send({ message: 'Не удалось прочитать выгрузку. Нужны шаги, сон или пульс с итогом по дням.' });
    }
    const rows = direct.success ? direct.data.days : (steps?.data?.data ?? []).map(item => ({
      date: item.date.slice(0, 10), steps: item.qty, measuredAt: received.toString(),
    }));
    if (rows.some(row => !day.safeParse(row.date).success ||
        Temporal.Instant.compare(row.measuredAt, received.add({ minutes: 5 })) > 0)) {
      return reply.code(400).send({ message: 'В выгрузке есть неверная дата.' });
    }
    if (new Set(rows.map(row => row.date)).size !== rows.length) {
      return reply.code(400).send({ message: 'Отправь только один суточный итог шагов на дату.' });
    }

    const processed = await transaction(async client => {
      const link = await linkedGoal(client, token);
      if (!link) return null;
      let saved = 0;
      if (sleep?.success) saved += await saveSleep(client, sleep.data, received);
      if (pulse?.success) saved += await savePulse(client, pulse.data, received);
      if (resting?.success) saved += await saveResting(client, resting.data, received);
      return saved + await saveSteps(client, link, rows, received);
    });
    if (processed === null) return reply.code(401).send({ message: 'Ключ Apple Health недействителен.' });
    return { processed };
  });

  // Answers are read by a person: the last action of the shortcut shows them on the phone.
  app.post(shortcutEndpoint, { bodyLimit: 1_048_576 }, async (request, reply) => {
    const received = Temporal.Now.instant();
    const token = bearer(request.headers.authorization);
    if (!token) return reply.code(401).send({ message: 'Нет ключа. Проверь заголовок Authorization.' });
    const input = shortcutInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: 'Не удалось прочитать данные. Проверь поля steps и days.' });
    const { data } = input;
    const steps = mergeSteps([data.steps, data.days], [data.phone, data.phoneDays], 200_000);
    const pulse = pulseDays(data.pulse, data.pulseDays);
    const resting = dailyValues(data.resting, data.restingDays, 20, 300);
    const nights = sleepNights(data.sleep, data.sleepStart, data.sleepEnd);
    if (!steps || !pulse || !resting || !nights) {
      request.log.warn({ shapes: Object.fromEntries(Object.entries(data).map(([name, values]) => [name, sampleShape(values)])),
        phases: [...new Set(data.sleep.map(label => label.replace(/\d/g, '9').slice(0, 30)))].slice(0, 10) },
        'Apple Health shortcut rejected');
    }
    const saved = await transaction(async client => {
      const link = await linkedGoal(client, token);
      if (!link) return false;
      if (steps?.length) {
        await saveSteps(client, link, steps.map(row => ({ date: row.date, steps: row.value, measuredAt: received.toString() })), received);
      }
      if (pulse) await savePulseDays(client, pulse, received);
      if (resting) await saveRestingPulse(client, resting, received);
      for (const night of nights ?? []) await saveNight(client, night, received);
      return true;
    });
    if (!saved) return reply.code(401).send({ message: 'Ключ не подходит. Возьми новый в настройках планера.' });
    const last = steps?.at(-1);
    const [, month, date] = last?.date.split('-') ?? [];
    const devices = last && data.phone.length ? ` (часы ${deviceTotal(data.steps, data.days, last.date, 200_000)}, телефон ${
      deviceTotal(data.phone, data.phoneDays, last.date, 200_000)})` : '';
    const report = [
      !steps ? 'Шаги не прочитались. Проверь, что у часов и телефона одинаковый Group by, а в датах включено время' : last ? `Шаги записаны, за ${date}.${month}: ${last.value}${devices}` : 'Шагов в выгрузке нет',
      !pulse ? 'Пульс не прочитался' : pulse.length && `Пульс записан, за ${pulse.at(-1)!.date.slice(8)}.${pulse.at(-1)!.date.slice(5, 7)}: ${
        [pulse.at(-1)!.low, pulse.at(-1)!.value, pulse.at(-1)!.high].filter(value => value !== null).join(' / ')}`,
      !resting ? 'Пульс в покое не прочитался' : resting.length && 'Пульс в покое записан',
      !nights ? 'Сон не прочитался' : nights.length && `Сон записан, за ${nights.at(-1)!.day.slice(8)}.${nights.at(-1)!.day.slice(5, 7)}: ${duration(nights.at(-1)!.asleep)}`,
    ].filter(Boolean).join('. ') + '.';
    return reply.code(steps?.length || pulse?.length || resting?.length || nights?.length ? 200 : 400).send({ message: report });
  });
}
