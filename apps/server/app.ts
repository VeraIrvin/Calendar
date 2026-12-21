import Fastify from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import files from '@fastify/static';
import { verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { asInstant, month, monthGrid, oneOffInput, zone } from '../../packages/domain/calendar.js';
import type { Entry, EventInput } from '../../packages/domain/calendar.js';
import { projectSchedule } from '../../packages/domain/schedule.js';
import { pool, transaction } from './db.js';
import { expandSeries, registerSeries } from './series.js';
import { registerGoals } from './goals.js';
import { registerEmotions } from './emotions.js';
import { readCycle, registerCycle } from './cycle.js';
import { picoocEndpoint, registerPicoocIngest, registerWeight } from './weight.js';
import { healthEndpoint, registerHealthIngest } from './health-steps.js';
import { registerCalendarSettings, withCalendarMarkers } from './calendar-settings.js';

const prefix = '/calendar/api/v1';
const deviceIngestRoutes = new Set([prefix + healthEndpoint, prefix + picoocEndpoint]);
const cookieName = 'planner_session';
const sessionSeconds = 30 * 24 * 60 * 60;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const credentials = z.object({
  username: z.string().trim().min(1).max(48),
  password: z.string().min(1).max(128),
}).strict();
const identifier = z.object({ id: z.uuid() });
const createEntry = z.object({ id: z.uuid(), event: oneOffInput }).strict();
const updateEntry = z.object({ version: z.number().int().positive(), event: oneOffInput }).strict();
const deleteEntry = z.object({ version: z.number().int().positive() }).strict();
const columns = `id, version, title, kind, color, emoji, intensity, notes,
  to_char(starts_on, 'YYYY-MM-DD') AS date,
  to_char(ends_on, 'YYYY-MM-DD') AS "endDate",
  to_char(starts_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "startTime",
  to_char(ends_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') AS "endTime",
  CASE WHEN unavailable_from IS NOT NULL THEN json_build_object(
    'from', to_char(unavailable_from, 'YYYY-MM-DD'), 'through', to_char(unavailable_through, 'YYYY-MM-DD')
  ) END AS unavailability`;

const publicScheduleResponse = {
  type: 'object',
  properties: {
    month: { type: 'string' },
    months: { type: 'array', items: { type: 'string' } },
    serverTime: { type: 'string' },
    days: { type: 'array', items: { type: 'object', properties: {
      date: { type: 'string' },
      allDay: { type: 'boolean' },
      intervals: { type: 'array', items: { type: 'object', properties: {
        start: { type: 'string' }, end: { type: 'string' },
      } } },
    } } },
  },
};

async function calendarEntries(first: string, last: string): Promise<Entry[]> {
  return transaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query<Entry>(`
      SELECT ${columns} FROM planner_event
      WHERE daterange(starts_on, ends_on, '[]') && daterange($1::date, $2::date, '[]')
    `, [first, last]);
    return [...rows, ...await expandSeries(client, first, last)];
  });
}

function values(entry: EventInput) {
  const end = entry.kind === 'note' ? entry.date : entry.endDate ?? entry.date;
  return [
    entry.title, entry.kind, entry.date, end,
    entry.kind === 'timed' ? asInstant(entry.date, entry.startTime!) : null,
    entry.kind === 'timed' ? asInstant(end, entry.endTime!) : null,
    entry.color, entry.notes ?? '',
    entry.unavailability?.from ?? null, entry.unavailability?.through ?? null,
    entry.emoji ?? null,
    entry.intensity ?? null,
  ];
}

const invalid = (reply: FastifyReply, message = 'Проверь данные и попробуй снова.') =>
  reply.code(400).send({ message });
const conflict = (reply: FastifyReply) =>
  reply.code(409).send({ message: 'Запись уже изменилась. Открой её заново.' });

export async function buildApp({ origin, originAliases = [], web = false, log = false, now = Temporal.Now.instant,
  picoocTokenDigest = process.env.PLANNER_PICOOC_TOKEN_SHA256 }: {
  origin: string; originAliases?: string[]; web?: boolean; log?: boolean; now?: () => Temporal.Instant;
  picoocTokenDigest?: string;
}) {
  const app = Fastify({ logger: log, bodyLimit: 16_384 });
  const allowedOrigins = new Set([origin, ...originAliases]);
  const sessionCookie = { path: '/calendar/', httpOnly: true, secure: origin.startsWith('https:'), sameSite: 'lax' as const };
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  async function session(request: FastifyRequest) {
    const token = request.cookies[cookieName];
    if (!token || !/^[\w-]{43}$/.test(token)) return null;
    const { rows } = await pool.query<{ username: string }>(`
      SELECT username FROM planner_session
      JOIN planner_owner ON planner_owner.id = planner_session.owner_id
      WHERE digest = $1 AND expires_at > now()
    `, [digest(token)]);
    return rows[0] ?? null;
  }

  app.get('/health/ready', async (_request, reply) => {
    try {
      const { rowCount } = await pool.query('SELECT id FROM planner_owner LIMIT 1');
      if (!rowCount) return reply.code(503).send({ status: 'unavailable' });
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  await app.register(async api => {
    api.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
          !allowedOrigins.has(request.headers.origin ?? '') &&
          !(request.method === 'POST' && deviceIngestRoutes.has(request.routeOptions.url ?? ''))) {
        return reply.code(403).send({ message: 'Запрос с неизвестного адреса.' });
      }
    });
    api.post('/auth/login', { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (request, reply) => {
      const input = credentials.safeParse(request.body);
      if (!input.success) return invalid(reply);
      const { rows } = await pool.query<{ username: string; password_hash: string }>(
        'SELECT username, password_hash FROM planner_owner WHERE id = 1',
      );
      const owner = rows[0];
      const verified = owner && await verify(owner.password_hash, input.data.password);
      if (!verified || owner.username !== input.data.username.toLowerCase()) {
        return reply.code(401).send({ message: 'Неверный логин или пароль.' });
      }
      const token = randomBytes(32).toString('base64url');
      const created = await transaction(async client => {
        await client.query('DELETE FROM planner_session WHERE expires_at <= now()');
        return client.query(`
          INSERT INTO planner_session(digest, owner_id, expires_at)
          SELECT $1, id, now() + $2 * interval '1 second'
          FROM planner_owner WHERE id = 1 AND password_hash = $3 FOR SHARE
        `, [digest(token), sessionSeconds, owner.password_hash]);
      });
      if (!created.rowCount) return reply.code(401).send({ message: 'Срок входа истёк. Попробуй снова.' });
      reply.setCookie(cookieName, token, { ...sessionCookie, maxAge: sessionSeconds });
      return { username: owner.username };
    });

    api.get('/auth/session', async (request, reply) => {
      const owner = await session(request);
      return owner ?? reply.code(401).send({ message: 'Войди, чтобы открыть календарь.' });
    });
    api.post('/auth/logout', async (request, reply) => {
      const token = request.cookies[cookieName];
      if (token) await pool.query('DELETE FROM planner_session WHERE digest = $1', [digest(token)]);
      return reply.clearCookie(cookieName, sessionCookie).code(204).send();
    });

    api.get('/public/schedule', { schema: { response: {
      200: publicScheduleResponse,
      404: { type: 'object', properties: { message: { type: 'string' } } },
    } } }, async (request, reply) => {
      reply.header('X-Robots-Tag', 'noindex');
      const query = z.object({ month: month.optional() }).strict().safeParse(request.query);
      if (!query.success) return invalid(reply, 'Выбери месяц расписания.');
      const serverTime = now();
      const current = serverTime.toZonedDateTimeISO(zone).toPlainDate().toPlainYearMonth();
      const months = [current.toString(), current.add({ months: 1 }).toString()];
      const selected = query.data.month ?? months[0];
      if (!months.includes(selected)) return reply.code(404).send({ message: 'Доступны текущий и следующий месяцы.' });
      const first = Temporal.PlainDate.from(selected + '-01');
      const last = first.with({ day: first.daysInMonth });
      const entries = await calendarEntries(first.toString(), last.toString());
      return { month: selected, months, serverTime: serverTime.toString(), days: projectSchedule(first, entries) };
    });

    await registerHealthIngest(api);
    await registerPicoocIngest(api, now, picoocTokenDigest);
    await api.register(async calendar => {
      const currentDay = () => now().toZonedDateTimeISO(zone).toPlainDate();
      calendar.addHook('preHandler', async (request, reply) => {
        if (!await session(request)) return reply.code(401).send({ message: 'Войди, чтобы открыть календарь.' });
      });
      calendar.get('/months/:month', async (request, reply) => {
        const input = z.object({ month }).safeParse(request.params);
        if (!input.success) return invalid(reply);
        const dates = monthGrid(input.data.month);
        const first = dates[0].toString();
        const last = dates.at(-1)!.toString();
        const entries = await withCalendarMarkers(await calendarEntries(first, last), first, last);
        entries.sort((a, b) => a.date.localeCompare(b.date) ||
          (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.title.localeCompare(b.title, 'ru') ||
          a.id.localeCompare(b.id));
        return { entries, cycle: await readCycle(first, last, currentDay()) };
      });
      calendar.post('/events', async (request, reply) => {
        const input = createEntry.safeParse(request.body);
        if (!input.success) return invalid(reply, input.error.issues.find(issue => issue.code === 'custom')?.message);
        const { id, event } = input.data;
        const { rows } = await pool.query<Entry>(`
          INSERT INTO planner_event(id, title, kind, starts_on, ends_on, starts_at, ends_at, color, notes, unavailable_from, unavailable_through, emoji, intensity)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,coalesce($13,'normal')) ON CONFLICT (id) DO NOTHING
          RETURNING ${columns}
        `, [id, ...values(event)]);
        if (rows[0]) return reply.code(201).send(rows[0]);
        const found = await pool.query<Entry>(`SELECT ${columns} FROM planner_event WHERE id=$1`, [id]);
        return found.rows[0] ?? conflict(reply);
      });
      calendar.put('/events/:id', async (request, reply) => {
        const params = identifier.safeParse(request.params);
        const input = updateEntry.safeParse(request.body);
        if (!params.success) return invalid(reply);
        if (!input.success) return invalid(reply, input.error.issues.find(issue => issue.code === 'custom')?.message);
        const { rows } = await pool.query<Entry>(`
          UPDATE planner_event SET title=$3, kind=$4, starts_on=$5, ends_on=$6, starts_at=$7,
            ends_at=$8, color=$9, notes=$10, unavailable_from=$11, unavailable_through=$12, emoji=$13,
            intensity=coalesce($14,intensity), version=version+1
          WHERE id=$1 AND version=$2 RETURNING ${columns}
        `, [params.data.id, input.data.version, ...values(input.data.event)]);
        return rows[0] ?? conflict(reply);
      });
      calendar.delete('/events/:id', async (request, reply) => {
        const params = identifier.safeParse(request.params);
        const input = deleteEntry.safeParse(request.body);
        if (!params.success || !input.success) return invalid(reply);
        const deleted = await pool.query('DELETE FROM planner_event WHERE id=$1 AND version=$2',
          [params.data.id, input.data.version]);
        return deleted.rowCount ? reply.code(204).send() : conflict(reply);
      });
      await registerSeries(calendar);
      await registerCalendarSettings(calendar);
      await registerEmotions(calendar);
      await registerCycle(calendar, currentDay);
      await registerWeight(calendar, now);
      await registerGoals(calendar, currentDay);
    });
  }, { prefix });

  if (web) {
    await app.register(files, { root: resolve('dist/web'), prefix: '/calendar/', index: false });
    app.get('/calendar', (_request, reply) => reply.redirect('/calendar/'));
    app.get('/calendar/', (_request, reply) => reply.header('Cache-Control', 'no-cache').sendFile('index.html'));
    app.get('/tracker/', (_request, reply) => reply.redirect('/tracker'));
    app.get('/tracker', (_request, reply) =>
      reply.header('Cache-Control', 'no-cache').header('X-Robots-Tag', 'noindex').sendFile('index.html'));
    app.get('/schedule/', (_request, reply) => reply.redirect('/schedule'));
    app.get('/schedule', (_request, reply) =>
      reply.header('Cache-Control', 'no-cache').header('X-Robots-Tag', 'noindex').sendFile('index.html'));
  }
  return app;
}
