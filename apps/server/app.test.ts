import { bodyMassIndex } from '../../packages/domain/weight.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { Temporal } from '@js-temporal/polyfill';
import { buildApp } from './app.js';
import { executeTelegramCommand, telegramDecision } from './telegram-calendar.js';
import { sendDueDigests } from './telegram-digest.js';
import { cycleMessage, executeCycleCommand, parseCycleText } from './telegram-cycle.js';
import { addReminder, cancelReminder, sendDueReminders, showReminders } from './telegram-reminders.js';
import { toggleHabit, trackerQuestions } from './telegram-tracker.js';
import { cycleBands, cycleStatus } from '../../packages/domain/cycle.js';
import { groundedTitle } from './telegram-intent.js';
import { careAnswer } from './telegram-care.js';
import type { Draft } from './telegram-intent.js';
import { isGlued, sameLetters, separateKnownWords } from './telegram-spaces.js';
import { Pool } from 'pg';
import { databaseUnavailable, migrate, pool, schemaReady } from './db.js';
import { asInstant, monthGrid } from '../../packages/domain/calendar.js';
import type { Entry } from '../../packages/domain/calendar.js';
import { moneyProgress } from '../../packages/domain/goals.js';
import type { Goal } from '../../packages/domain/goals.js';

const origin = 'http://127.0.0.1:5173';
const api = '/calendar/api/v1';
after(() => pool.end());

test('month starts on Monday and timestamps are interpreted in Moscow', () => {
  const dates = monthGrid('2027-01');
  assert.equal(dates[0].toString(), '2026-12-28');
  assert.equal(dates.at(-1)?.toString(), '2027-01-31');
  assert.equal(asInstant('2027-01-01', '00:30'), '2026-12-31T21:30:00Z');
});

test('a savings goal that starts in December still has twelve monthly norms on the mountain', () => {
  const date = '2026-12-20';
  const goal: Goal = {
    id: randomUUID(), title: 'Накопления', kind: 'entries', year: 2026, version: 1, startsOn: date, stopsOn: null,
    color: 'green', emoji: null, unit: '₽', routine: null,
    targets: [{ period: 'month', from: date, amount: '85000' }],
  };
  const progress = moneyProgress(goal, [{ id: goal.id, date, amount: '19400.00', done: false }], 2026, date);
  assert.equal(progress.target, 1020000);
  assert.equal(progress.amount, 19400);
  assert.deepEqual(progress.months[11], { month: '2026-12', amount: 19400, target: 85000 });
});

test('owner can create, edit and delete events with protected and versioned writes', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const password = 'test-fixture-passphrase';
  await pool.query('DELETE FROM planner_owner WHERE id = 1');
  await pool.query('INSERT INTO planner_owner VALUES (1,$1,$2)', ['tester', await hash(password)]);
  const alias = 'http://localhost:5173';
  const app = await buildApp({ origin, originAliases: [alias] });
  const id = randomUUID();
  const period = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_event WHERE id IN ($1,$2)', [id, period]);
    await app.close();
  });
  const calendar = api + '/months/2027-01';
  assert.equal((await app.inject({ url: calendar })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin: 'https://other.invalid' }, payload: { username: 'tester', password } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin: 'http://localhost:5174' }, payload: { username: 'tester', password } })).statusCode, 403);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin: alias }, payload: { username: 'tester', password } });
  assert.equal(login.statusCode, 200);
  assert.match(String(login.headers['set-cookie']), /HttpOnly/);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const entry = { title: 'Встреча', kind: 'timed', date: '2027-01-02', startTime: '12:00', endTime: '13:00', color: 'violet' };
  const jsonHeaders = { ...headers, 'content-type': 'application/json' };
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers: jsonHeaders,
    payload: { id, event: { ...entry, endTime: '11:00' } } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers,
    payload: { id, event: { ...entry, emoji: '🌿🌱' } } })).statusCode, 400);
  const first = await app.inject({ method: 'POST', url: api + '/events', headers, payload: { id, event: entry } });
  assert.equal(first.statusCode, 201);
  assert.equal(first.json().intensity, 'normal');
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers, payload: { id, event: entry } })).statusCode, 200);
  const vacation = { title: '', kind: 'period', date: '2026-12-20', endDate: '2027-01-03', color: 'teal', emoji: '🏝️',
    unavailability: { from: '2026-12-24', through: '2027-01-02' },
  };
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers,
    payload: { id: period, event: { ...vacation, unavailability: { ...vacation.unavailability, through: '2027-01-04' } } } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers,
    payload: { id: period, event: { ...vacation, emoji: null } } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers,
    payload: { id: period, event: { ...vacation, intensity: 'soft' } } })).statusCode, 201);
  const read = await app.inject({ url: calendar, headers });
  assert.equal(read.statusCode, 200);
  assert.equal(read.json().entries.find((row: { id: string }) => row.id === id).startTime, '12:00');
  const savedPeriod = read.json().entries.find((row: { id: string }) => row.id === period);
  assert.equal(savedPeriod.title, '');
  assert.deepEqual(savedPeriod.unavailability, vacation.unavailability);
  assert.equal(savedPeriod.emoji, vacation.emoji);
  assert.equal(savedPeriod.color, 'teal');
  assert.equal(savedPeriod.intensity, 'soft');
  assert.equal((await app.inject({ method: 'PUT', url: api + '/events/' + period, headers,
    payload: { version: 1, event: { ...vacation, emoji: null } } })).statusCode, 400);
  const editedPeriod = await app.inject({ method: 'PUT', url: api + '/events/' + period, headers,
    payload: { version: 1, event: { ...vacation, title: 'Период', unavailability: null, emoji: null } } });
  assert.equal(editedPeriod.statusCode, 200);
  assert.equal(editedPeriod.json().unavailability, null);
  assert.equal(editedPeriod.json().emoji, null);
  assert.equal(editedPeriod.json().intensity, 'soft');
  assert.equal((await app.inject({ method: 'PUT', url: api + '/events/' + id, headers,
    payload: { version: 1, event: { ...entry, title: 'Изменено' } } })).json().version, 2);
  assert.equal((await app.inject({ method: 'DELETE', url: api + '/events/' + id, headers, payload: { version: 1 } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'DELETE', url: api + '/events/' + id, headers, payload: { version: 2 } })).statusCode, 204);
  assert.equal((await app.inject({ method: 'POST', url: api + '/auth/logout', headers })).statusCode, 204);
  assert.equal((await app.inject({ url: calendar, headers })).statusCode, 401);
});

test('weekly series keep their marker, exceptions and historical hours across rule changes', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const seriesId = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_series WHERE id=$1', [seriesId]);
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const entry = { title: 'Тренировка', kind: 'timed', date: '2027-03-01', startTime: '12:00', endTime: '13:00', color: 'violet' };
  const base = api + '/series/' + seriesId;
  async function entries(month: string) {
    const response = await app.inject({ url: api + '/months/' + month, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().entries.filter((row: { series?: { id: string } }) => row.series?.id === seriesId);
  }
  const created = await app.inject({ method: 'POST', url: api + '/series', headers,
    payload: { id: seriesId, event: entry, weekdays: [1, 4], marker: { color: 'violet', emoji: '🏋️' } } });
  assert.equal(created.statusCode, 201, created.body);
  const baseline = await entries('2027-03');
  assert.equal(baseline.find((row: { date: string }) => row.date === '2027-03-04').series.emoji, '🏋️');
  const moved = await app.inject({ method: 'PUT', url: base + '/occurrences/2027-03-29', headers,
    payload: { version: 1, scope: 'single', event: { ...entry, date: '2027-04-08', startTime: '16:00', endTime: '17:00' },
      marker: { color: 'blue', emoji: '🎾', intensity: 'strong' } } });
  assert.equal(moved.statusCode, 204, moved.body);
  assert.ok((await entries('2027-03')).every((row: Entry) => row.series?.emoji === '🎾' && row.color === 'blue' && row.intensity === 'strong'));
  assert.equal((await app.inject({ method: 'DELETE', url: base + '/occurrences/2027-03-18', headers,
    payload: { version: 2, scope: 'single' } })).statusCode, 204);
  const changed = await app.inject({ method: 'PUT', url: base + '/occurrences/2027-03-08', headers,
    payload: { version: 3, scope: 'following', weekdays: [1, 4, 5], event: { ...entry, date: '2027-03-08', startTime: '14:00', endTime: '15:00' },
      marker: { color: 'amber', emoji: null } } });
  assert.equal(changed.statusCode, 204, changed.body);
  const march = await entries('2027-03');
  const on = (day: string) => march.find((row: { date: string }) => row.date === day);
  assert.equal(on('2027-03-01').startTime, '12:00');
  assert.equal(on('2027-03-08').startTime, '14:00');
  assert.equal(on('2027-03-12').startTime, '14:00');
  assert.equal(on('2027-03-01').series.emoji, null);
  assert.equal(on('2027-03-08').color, 'amber');
  assert.equal(on('2027-03-18'), undefined);
  assert.equal(on('2027-03-29'), undefined);
  assert.equal((await app.inject({ method: 'PATCH', url: base + '/marker', headers,
    payload: { version: 3, color: 'green', emoji: '🌿' } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'PATCH', url: base + '/marker', headers,
    payload: { version: 4, color: 'green', emoji: '🌿' } })).statusCode, 204);
  const april = await entries('2027-04');
  const movedRow = april.find((row: { series: { originalDate: string } }) => row.series.originalDate === '2027-03-29');
  assert.equal(movedRow.date, '2027-04-08');
  assert.equal(movedRow.startTime, '16:00');
  assert.equal(movedRow.series.emoji, '🌿');
  assert.equal(movedRow.color, 'green');
  assert.equal(movedRow.intensity, 'strong');
  assert.equal((await app.inject({ method: 'DELETE', url: base + '/occurrences/2027-03-22', headers,
    payload: { version: 5, scope: 'following' } })).statusCode, 204);
  assert.equal((await entries('2027-04')).length, 0);
  assert.ok((await entries('2027-03')).some((row: { date: string }) => row.date === '2027-03-01'));
  assert.equal((await app.inject({ method: 'DELETE', url: base, headers, payload: { version: 5 } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'DELETE', url: base, headers, payload: { version: 6 } })).statusCode, 204);
  assert.equal((await entries('2027-03')).length, 0);
  const remaining = await pool.query(`
    SELECT 1 FROM planner_series_exception WHERE series_id=$1
    UNION ALL SELECT 1 FROM planner_series_rule WHERE series_id=$1
  `, [seriesId]);
  assert.equal(remaining.rowCount, 0);
  await app.inject({ method: 'POST', url: api + '/auth/logout', headers });
});

test('series use the configured number of weeks across months and interval changes', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const id = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_series WHERE id=$1', [id]);
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const event = { title: 'Встреча', kind: 'timed', date: '2027-03-04', startTime: '12:00', endTime: '13:00', color: 'blue' };
  const series = { id, event, weekdays: [1, 4], marker: { color: 'blue', emoji: null } };
  for (const weekInterval of [0, -1, 1.5]) {
    assert.equal((await app.inject({ method: 'POST', url: api + '/series', headers,
      payload: { ...series, weekInterval } })).statusCode, 400);
  }
  assert.equal((await app.inject({ method: 'POST', url: api + '/series', headers,
    payload: { ...series, weekInterval: 2 } })).statusCode, 201);

  async function occurrences(month: string) {
    const response = await app.inject({ url: api + '/months/' + month, headers });
    assert.equal(response.statusCode, 200);
    return response.json().entries
      .filter((entry: { date: string; series?: { id: string } }) => entry.series?.id === id && entry.date.startsWith(month))
      .map((entry: { date: string; series: { weekInterval: number } }) => [entry.date, entry.series.weekInterval]);
  }
  assert.deepEqual(await occurrences('2027-03'), [
    ['2027-03-04', 2], ['2027-03-15', 2], ['2027-03-18', 2], ['2027-03-29', 2],
  ]);
  const base = api + '/series/' + id + '/occurrences/';
  assert.equal((await app.inject({ method: 'DELETE', url: base + '2027-03-11', headers,
    payload: { version: 1, scope: 'single' } })).statusCode, 409);

  assert.equal((await app.inject({ method: 'PUT', url: base + '2027-03-18', headers,
    payload: { version: 1, scope: 'following', event: { ...event, date: '2027-03-18' }, weekdays: [1, 4], weekInterval: 3 },
  })).statusCode, 204);
  assert.deepEqual(await occurrences('2027-03'), [['2027-03-04', 2], ['2027-03-15', 2], ['2027-03-18', 3]]);
  assert.deepEqual(await occurrences('2027-04'), [['2027-04-05', 3], ['2027-04-08', 3], ['2027-04-26', 3], ['2027-04-29', 3]]);
});

test('monthly series use selected dates, skip missing dates and support unnamed occurrences', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const seriesId = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_series WHERE id=$1', [seriesId]);
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const entry = { title: '', kind: 'timed', date: '2027-02-06', startTime: '12:00', endTime: '13:00', color: 'blue' };
  const marker = { color: 'blue', emoji: '🌿' };
  const payload = { id: seriesId, event: entry, monthDays: [5, 20, 31], marker };
  const create = (body: object) => app.inject({ method: 'POST', url: api + '/series', headers, payload: body });
  assert.equal((await create({ ...payload, monthDays: [5, 5] })).statusCode, 400);
  assert.equal((await create({ ...payload, weekdays: [5] })).statusCode, 400);
  assert.equal((await create({ ...payload, marker: { ...marker, emoji: null } })).statusCode, 400);
  assert.equal((await create(payload)).statusCode, 201);
  const base = api + '/series/' + seriesId;
  async function entries(month: string): Promise<Entry[]> {
    const response = await app.inject({ url: api + '/months/' + month, headers });
    assert.equal(response.statusCode, 200);
    return response.json().entries.filter((item: Entry) => item.series?.id === seriesId && item.date.startsWith(month));
  }
  assert.deepEqual((await entries('2027-02')).map(item => item.date), ['2027-02-20']);
  const march = await entries('2027-03');
  assert.deepEqual(march.map(item => item.date), ['2027-03-05', '2027-03-20', '2027-03-31']);
  assert.ok(march.every(item => item.title === '' && item.series?.emoji === '🌿'));
  assert.deepEqual(march[0].series?.monthDays, [5, 20, 31]);
  assert.deepEqual((await entries('2027-04')).map(item => item.date), ['2027-04-05', '2027-04-20']);
  const clearMarker = await app.inject({ method: 'PATCH', url: base + '/marker', headers,
    payload: { version: 1, ...marker, emoji: null } });
  assert.equal(clearMarker.statusCode, 400);
  const move = (date: string) => app.inject({ method: 'PUT', url: base + '/occurrences/' + date, headers,
    payload: { version: 1, scope: 'single', event: { ...entry, date: '2027-03-21' } } });
  assert.equal((await move('2027-03-06')).statusCode, 409);
  assert.equal((await move('2027-03-20')).statusCode, 204);
  const weekly = await app.inject({ method: 'PUT', url: base + '/occurrences/2027-03-31', headers,
    payload: { version: 2, scope: 'following', weekdays: [3], event: { ...entry, date: '2027-03-31' } } });
  assert.equal(weekly.statusCode, 204);
  const updatedMarch = await entries('2027-03');
  assert.deepEqual(updatedMarch.map(item => item.date), ['2027-03-05', '2027-03-21', '2027-03-31']);
  assert.deepEqual(updatedMarch[1].series?.monthDays, [5, 20, 31]);
  assert.equal(updatedMarch[2].series?.monthDays, undefined);
  assert.deepEqual((await entries('2027-04')).map(item => item.date), ['2027-04-07', '2027-04-14', '2027-04-21', '2027-04-28']);
});

test('calendar settings replace legacy paydays and add private birthday notes', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin, now: () => Temporal.Instant.from('2026-12-21T12:00:00Z') });
  const seriesId = randomUUID();
  let birthdayId: string | undefined;
  t.after(async () => {
    if (birthdayId) await pool.query('DELETE FROM planner_birthday WHERE id=$1', [birthdayId]);
    await pool.query('DELETE FROM planner_calendar_preferences WHERE id=1');
    await pool.query('DELETE FROM planner_series WHERE id=$1', [seriesId]);
    await app.close();
  });
  const settings = api + '/calendar-settings';
  assert.equal((await app.inject({ url: settings })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const readMonth = async (year: number) => {
    const response = await app.inject({ url: api + `/months/${year}-12`, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().entries as Entry[];
  };
  const previous = await app.inject({ method: 'POST', url: api + '/series', headers, payload: {
    id: seriesId, event: { title: '', kind: 'note', date: '2026-12-05', color: 'green' },
    marker: { color: 'green', emoji: '💰' }, monthDays: [5, 20], weekendToFriday: true,
  } });
  assert.equal(previous.statusCode, 201);
  assert.deepEqual((await readMonth(2026)).filter(entry => entry.series?.id === seriesId).map(entry => entry.date),
    ['2026-12-04', '2026-12-18']);
  const paydays = await app.inject({ method: 'PUT', url: settings + '/paydays', headers, payload: { days: [12, 13] } });
  assert.equal(paydays.statusCode, 200, paydays.body);
  const birthdays = settings + '/birthdays';
  const invalid = await app.inject({ method: 'POST', url: birthdays, headers, payload: { name: 'Ира', month: 2, day: 30 } });
  assert.equal(invalid.statusCode, 400);
  const birthday = await app.inject({ method: 'POST', url: birthdays, headers, payload: { name: 'Ира', month: 12, day: 11 } });
  assert.equal(birthday.statusCode, 201, birthday.body);
  birthdayId = birthday.json().id;
  const entries = await readMonth(2026);
  assert.ok(entries.every(entry => entry.series?.id !== seriesId));
  assert.deepEqual(entries.filter(entry => entry.calendarMarker && entry.date.startsWith('2026-12')).map(
    ({ date, kind, emoji, title, startTime }) => [date, kind, emoji, title, startTime]),
  [['2026-12-11', 'note', '💰', '', undefined], ['2026-12-11', 'note', '🎂', 'День рождения Ира', undefined]]);
  assert.ok((await readMonth(2027)).some(entry => entry.calendarMarker === 'birthday' && entry.date === '2027-12-11'));
  const guest = await app.inject({ url: api + '/public/schedule?month=2026-12' });
  assert.equal(guest.statusCode, 200);
  assert.doesNotMatch(guest.body, /Ира|🎂|💰/u);
});

test('monthly emoji notes move Saturday and Sunday to the preceding Friday', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const id = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_series WHERE id=$1', [id]);
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const event = { title: '', kind: 'note', date: '2026-12-05', color: 'green' };
  const created = await app.inject({ method: 'POST', url: api + '/series', headers,
    payload: { id, event, marker: { color: 'green', emoji: '💰' }, monthDays: [5, 20], weekendToFriday: true } });
  assert.equal(created.statusCode, 201, created.body);

  async function entries(month: string) {
    const response = await app.inject({ url: api + '/months/' + month, headers });
    assert.equal(response.statusCode, 200);
    return (response.json().entries as Entry[]).filter(item => item.series?.id === id && item.date.startsWith(month));
  }
  const december = await entries('2026-12');
  assert.deepEqual(december.map(item => [item.series?.originalDate, item.date]), [
    ['2026-12-05', '2026-12-04'], ['2026-12-20', '2026-12-18'],
  ]);
  assert.ok(december.every(item => item.kind === 'note' && item.endDate === item.date &&
    !item.title && !item.startTime && !item.endTime && item.series?.emoji === '💰' && item.series.weekendToFriday));
  assert.deepEqual((await entries('2027-01')).map(item => item.date), ['2027-01-05', '2027-01-20']);

  const moved = await app.inject({ method: 'PUT', url: api + '/series/' + id + '/occurrences/2026-12-05', headers,
    payload: { scope: 'single', version: 1, event: { ...event, date: '2026-12-07' } } });
  assert.equal(moved.statusCode, 204, moved.body);
  const deleted = await app.inject({ method: 'DELETE', url: api + '/series/' + id + '/occurrences/2026-12-20', headers,
    payload: { scope: 'single', version: 2 } });
  assert.equal(deleted.statusCode, 204, deleted.body);
  assert.deepEqual((await entries('2026-12')).map(item => item.date), ['2026-12-07']);
  assert.deepEqual((await entries('2027-01')).map(item => item.date), ['2027-01-05', '2027-01-20']);
});

test('guest schedule exposes only intervals for the two Moscow months', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  let time = Temporal.Instant.from('2027-12-31T20:59:59Z');
  const app = await buildApp({ origin, now: () => time });
  const eventIds: string[] = [];
  const seriesId = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_event WHERE id = ANY($1::uuid[])', [eventIds]);
    await pool.query('DELETE FROM planner_series WHERE id=$1', [seriesId]);
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const display = { title: 'private-title', color: 'blue', emoji: '💰', notes: 'private-note' };
  for (const event of [
    { kind: 'timed', date: '2027-12-30', startTime: '10:00', endTime: '19:00' },
    { kind: 'timed', date: '2027-12-30', startTime: '18:45', endTime: '22:30' },
    { kind: 'timed', date: '2027-12-30', startTime: '22:30', endTime: '23:30' },
    { kind: 'timed', date: '2027-12-31', endDate: '2028-01-01', startTime: '23:00', endTime: '01:00' },
    { kind: 'period', date: '2027-12-29', endDate: '2028-01-02', unavailability: { from: '2028-01-02', through: '2028-01-02' } },
    { kind: 'timed', date: '2028-01-02', startTime: '11:00', endTime: '12:00' },
  ]) {
    const id = randomUUID();
    eventIds.push(id);
    const created = await app.inject({ method: 'POST', url: api + '/events', headers, payload: { id, event: { ...display, ...event } } });
    assert.equal(created.statusCode, 201, created.body);
  }
  const event = { title: 'private-series', color: 'blue', kind: 'timed', date: '2028-01-05', startTime: '12:00', endTime: '13:00' };
  const created = await app.inject({ method: 'POST', url: api + '/series', headers,
    payload: { id: seriesId, event, monthDays: [5, 20], marker: { color: 'blue', emoji: '💰' } } });
  assert.equal(created.statusCode, 201, created.body);
  const moved = await app.inject({ method: 'PUT', url: api + '/series/' + seriesId + '/occurrences/2028-01-05', headers,
    payload: { event: { ...event, date: '2028-01-07' }, scope: 'single', version: 1 } });
  assert.equal(moved.statusCode, 204, moved.body);
  const canceled = await app.inject({ method: 'DELETE', url: api + '/series/' + seriesId + '/occurrences/2028-01-20', headers,
    payload: { scope: 'single', version: 2 } });
  assert.equal(canceled.statusCode, 204, canceled.body);

  const route = api + '/public/schedule';
  const get = (query = '') => app.inject({ url: route + query });
  const decemberResponse = await get();
  assert.equal(decemberResponse.statusCode, 200, decemberResponse.body);
  assert.equal(decemberResponse.headers['cache-control'], 'no-store');
  assert.doesNotMatch(decemberResponse.body, /private-|💰/u);
  const december = decemberResponse.json();
  assert.deepEqual(Object.keys(december).sort(), ['days', 'month', 'months', 'serverTime']);
  assert.equal(december.serverTime, '2027-12-31T20:59:59Z');
  assert.equal(december.month, '2027-12');
  assert.deepEqual(december.months, ['2027-12', '2028-01']);
  assert.deepEqual(december.days.slice(-3), [
    { date: '2027-12-29', allDay: false, intervals: [] },
    { date: '2027-12-30', allDay: false, intervals: [{ start: '10:00', end: '22:30' }, { start: '22:30', end: '23:30' }] },
    { date: '2027-12-31', allDay: false, intervals: [{ start: '23:00', end: '24:00' }] },
  ]);
  const januaryResponse = await get('?month=2028-01');
  assert.equal(januaryResponse.statusCode, 200, januaryResponse.body);
  assert.doesNotMatch(januaryResponse.body, /private-|💰/u);
  const january = januaryResponse.json();
  assert.deepEqual(january.days.slice(0, 2), [
    { date: '2028-01-01', allDay: false, intervals: [{ start: '00:00', end: '01:00' }] },
    { date: '2028-01-02', allDay: true, intervals: [] },
  ]);
  assert.deepEqual(january.days[4].intervals, []);
  assert.deepEqual(january.days[6].intervals, [{ start: '12:00', end: '13:00' }]);
  assert.deepEqual(january.days[19].intervals, []);
  assert.equal((await get('?month=2028-02')).statusCode, 404);
  assert.equal((await get('?month=2028-13')).statusCode, 400);
  assert.equal((await app.inject({ url: api + '/months/2028-01' })).statusCode, 401);

  time = Temporal.Instant.from('2027-12-31T21:00:00Z');
  assert.equal((await get('?month=2027-12')).statusCode, 404);
  assert.deepEqual((await get()).json().months, ['2028-01', '2028-02']);
});

test('owner can edit custom goals and change a target without losing earlier norms', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const id = randomUUID();
  const habitId = randomUUID();
  const emotionId = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_goal WHERE id IN ($1,$2,$3)', [id, habitId, emotionId]);
    await app.close();
  });
  const route = api + '/goals';
  assert.equal((await app.inject({ url: route + '?year=2027' })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const goal = { title: 'Погашение займа', kind: 'entries', startsOn: '2027-01-03', color: 'green',
    emoji: '💰', unit: '₽', routine: null };
  const target = { period: 'month', from: '2027-01-03', amount: '85000' };
  const habit = { ...goal, title: 'Французские слова', kind: 'habit', unit: null, routine: 'morning', emoji: null };
  const create = (payload: object) => app.inject({ method: 'POST', url: route, headers, payload });
  const update = (payload: object) => app.inject({ method: 'PUT', url: route + '/' + id, headers, payload });
  assert.equal((await create({ id, year: 2028, goal })).statusCode, 400);
  assert.equal((await create({ id, year: 2027, goal, target: { ...target, amount: '0' } })).statusCode, 400);
  const initial = await create({ id, year: 2027, goal, target });
  assert.equal(initial.statusCode, 201, initial.body);
  assert.equal((await create({ id, year: 2027, goal, target })).statusCode, 200);
  const createdHabit = await create({ id: habitId, year: 2027, goal: habit });
  assert.equal(createdHabit.statusCode, 201, createdHabit.body);
  assert.deepEqual(createdHabit.json().targets, []);
  const emotion = { ...habit, title: 'Настроение', kind: 'emotion', routine: null };
  const createdEmotion = await create({ id: emotionId, year: 2027, goal: emotion });
  assert.equal(createdEmotion.statusCode, 400, createdEmotion.body);
  assert.equal((await update({ version: 1, goal: emotion })).statusCode, 400);
  const renamed = { ...goal, title: 'Кредит' };
  const changed = await update({ version: 1, goal: renamed, target: { ...target, from: '2027-03-01', amount: '96000.25' } });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.equal(changed.json().title, 'Кредит');
  assert.deepEqual(changed.json().targets, [
    { ...target, amount: '85000.00' },
    { ...target, from: '2027-03-01', amount: '96000.25' },
  ]);
  assert.equal((await update({ version: 1, goal })).statusCode, 409);
  assert.equal((await update({ version: 2, goal: { ...renamed, startsOn: '2027-02-01' } })).statusCode, 400);
  assert.equal((await update({ version: 2, goal: renamed, target: { ...target, from: '2027-06-01', amount: null } })).statusCode, 200);
  const { goals } = (await app.inject({ url: route + '?year=2027', headers })).json();
  const saved = goals.find((item: { id: string }) => item.id === id);
  assert.deepEqual(saved.targets.at(-1), { ...target, from: '2027-06-01', amount: null });
  assert.equal(saved.targets.length, 3);
  assert.equal(saved.version, 3);
  const other = (await app.inject({ url: route + '?year=2028', headers })).json();
  assert.ok(other.goals.some((item: { id: string }) => item.id === id));
  assert.ok(other.goals.some((item: { id: string }) => item.id === habitId));
});

test('goal activity records habits, one daily value and separate contributions', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  let time = Temporal.Instant.from('2027-01-04T10:00:00Z');
  const app = await buildApp({ origin, now: () => time });
  const ids = { habit: randomUUID(), daily: randomUUID(), entries: randomUUID() };
  t.after(async () => {
    await pool.query('DELETE FROM planner_goal WHERE id = ANY($1::uuid[])', [Object.values(ids)]);
    await app.close();
  });
  const goals = api + '/goals';
  const base = (kind: keyof typeof ids) => goals + '/' + ids[kind] + '/activity';
  assert.equal((await app.inject({ url: base('daily') + '?month=2027-01' })).statusCode, 401);
  assert.equal((await app.inject({ url: goals + '/habits?week=2027-01-04' })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const profile = { title: 'Учёт', kind: 'habit', startsOn: '2027-01-03', color: 'green',
    emoji: null, unit: null, routine: null };
  for (const kind of ['habit', 'daily', 'entries'] as const) {
    const created = await app.inject({ method: 'POST', url: goals, headers, payload: { id: ids[kind], year: 2027, goal: { ...profile, kind } } });
    assert.equal(created.statusCode, 201, created.body);
  }
  const add = (kind: keyof typeof ids, activity: object, id = randomUUID()) =>
    app.inject({ method: 'POST', url: base(kind), headers, payload: { id, activity } });
  const edit = (kind: keyof typeof ids, id: string, version: number, activity: object) =>
    app.inject({ method: 'PUT', url: base(kind) + '/' + id, headers, payload: { version, activity } });
  const remove = (kind: keyof typeof ids, id: string, version: number) =>
    app.inject({ method: 'DELETE', url: base(kind) + '/' + id, headers, payload: { version } });
  async function read(kind: keyof typeof ids, month = '2027-01') {
    const response = await app.inject({ url: base(kind) + '?month=' + month, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }

  const habit = { kind: 'habit', date: '2027-01-04', status: 'done' };
  const mark = randomUUID();
  assert.equal((await add('habit', { ...habit, date: '2027-01-02' })).statusCode, 400);
  assert.equal((await add('habit', habit, mark)).statusCode, 201);
  assert.equal((await add('habit', habit, mark)).statusCode, 200);
  assert.equal((await add('habit', habit)).statusCode, 409);
  const garden = await app.inject({ url: goals + '/habits?week=2027-01-04', headers });
  assert.equal(garden.statusCode, 200, garden.body);
  const { habits } = garden.json();
  assert.deepEqual(habits.filter((item: { id: string }) => Object.values(ids).some(id => id === item.id)).map(
    (item: { id: string; marks: object[] }) => ({ id: item.id, marks: item.marks }),
  ), [{ id: ids.habit, marks: [{ ...habit, id: mark, version: 1 }] }]);
  const laterWeek = await app.inject({ url: goals + '/habits?week=2027-01-11', headers });
  assert.deepEqual(laterWeek.json().habits.find((item: { id: string }) => item.id === ids.habit).marks, []);
  assert.equal((await app.inject({ url: goals + '/habits?week=2027-01-05', headers })).statusCode, 400);
  assert.deepEqual((await read('habit')).month, { amount: null, done: 1, skipped: 0 });
  const changedHabit = await edit('habit', mark, 1, { ...habit, status: 'skipped' });
  assert.equal(changedHabit.statusCode, 204, changedHabit.body);
  assert.deepEqual((await read('habit')).year, { amount: null, done: 0, skipped: 1 });
  assert.equal((await remove('habit', mark, 2)).statusCode, 204);
  assert.deepEqual((await read('habit')).records, []);
  const gardenRoute = goals + '/' + ids.habit + '/habits/';
  const toggle = (date: string, done: boolean) => app.inject({ method: 'PUT', url: gardenRoute + date, headers, payload: { done } });
  const planted = await toggle('2027-01-07', true);
  assert.equal(planted.statusCode, 200, planted.body);
  assert.equal(planted.json().mark.status, 'done');
  assert.deepEqual((await toggle('2027-01-07', true)).json(), planted.json());
  assert.equal((await toggle('2027-01-11', true)).statusCode, 409);
  assert.deepEqual((await toggle('2027-01-07', false)).json(), { mark: null });
  assert.equal((await toggle('2027-01-07', true)).statusCode, 200);
  time = Temporal.Instant.from('2027-01-11T00:00:00Z');
  assert.equal((await toggle('2027-01-07', false)).statusCode, 409);
  assert.equal((await read('habit')).month.done, 1);

  const daily = { kind: 'daily', date: '2027-01-04', amount: '8000' };
  const total = randomUUID();
  assert.equal((await add('daily', habit)).statusCode, 400);
  assert.equal((await add('daily', daily, total)).statusCode, 201);
  assert.equal((await edit('daily', total, 1, { ...daily, amount: '9400' })).statusCode, 204);
  assert.equal((await edit('daily', total, 1, daily)).statusCode, 409);
  assert.equal((await read('daily')).month.amount, '9400.00');
  assert.equal((await add('daily', { ...daily, date: '2027-02-01', amount: '0' })).statusCode, 201);
  assert.equal((await add('daily', { ...daily, date: '2027-02-02', amount: '-100' })).statusCode, 400);
  assert.equal((await read('daily', '2027-02')).month.amount, '0.00');
  assert.equal((await read('daily', '2027-02')).year.amount, '9400.00');
  const changeType = await app.inject({ method: 'PUT', url: goals + '/' + ids.daily, headers, payload: { version: 1, goal: profile } });
  assert.equal(changeType.statusCode, 400);

  const entry = { kind: 'entries', date: '2027-01-04', amount: '5000.25' };
  const first = randomUUID();
  const second = randomUUID();
  assert.equal((await add('entries', entry, first)).statusCode, 201);
  assert.equal((await add('entries', { ...entry, amount: '10000.10' }, second)).statusCode, 201);
  assert.equal((await add('entries', { ...entry, date: '2027-02-02', amount: '65000' })).statusCode, 201);
  const january = await read('entries');
  assert.equal(january.records.length, 2);
  assert.equal(january.month.amount, '15000.35');
  assert.equal(january.year.amount, '80000.35');
  assert.equal((await remove('daily', first, 1)).statusCode, 409);
  assert.equal((await edit('entries', second, 1, { ...entry, amount: '8000' })).statusCode, 204);
  assert.equal((await remove('entries', first, 1)).statusCode, 204);
  assert.equal((await read('entries')).month.amount, '8000.00');
  assert.equal((await add('entries', { ...entry, amount: '-1000' })).statusCode, 201);
  assert.equal((await read('entries')).month.amount, '7000.00');
  assert.equal((await read('entries')).year.amount, '72000.00');

  time = Temporal.Instant.from('2027-02-01T00:00:00Z');
  const beforeStart = { ...entry, date: '2027-01-02', amount: '100' };
  const correct = (kind: keyof typeof ids, activity: object, id = randomUUID()) => app.inject({
    method: 'POST', url: base(kind), headers, payload: { id, activity, correction: true },
  });
  assert.equal((await add('entries', beforeStart)).statusCode, 400);
  assert.equal((await correct('entries', { ...beforeStart, date: '2026-12-31' })).statusCode, 400);
  assert.equal((await correct('entries', { ...beforeStart, date: '2027-02-01' })).statusCode, 400);
  assert.equal((await correct('habit', habit)).statusCode, 400);
  const correctionId = randomUUID();
  assert.equal((await correct('entries', beforeStart, correctionId)).statusCode, 201);
  assert.equal((await correct('entries', beforeStart, correctionId)).statusCode, 200);
  assert.equal((await read('entries')).month.amount, '7100.00');
  const updated = await app.inject({ method: 'PUT', url: goals + '/' + ids.entries, headers,
    payload: { version: 1, goal: { ...profile, kind: 'entries', title: 'Накопления' } } });
  assert.equal(updated.statusCode, 200, updated.body);
});

test('Apple Health imports only authorized daily step totals and preserves manual corrections', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin, now: () => Temporal.Instant.from('2027-01-15T10:00:00Z') });
  const goalId = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_goal WHERE id=$1', [goalId]);
    await pool.query("DELETE FROM planner_sleep WHERE day BETWEEN '2027-01-09' AND '2027-01-11'");
    await pool.query("DELETE FROM planner_pulse WHERE day='2027-01-10'");
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const goal = { title: 'Steps', kind: 'daily', startsOn: '2027-01-03', color: 'blue', emoji: null, unit: 'шаги', routine: null };
  const target = { period: 'day', from: '2027-01-03', amount: '8000' };
  const path = api + '/goals/steps?year=2027';
  assert.equal((await app.inject({ url: path })).statusCode, 401);
  const added = await app.inject({ method: 'POST', url: api + '/goals', headers, payload: { id: goalId, year: 2027, goal, target } });
  assert.equal(added.statusCode, 201);
  const settings = api + '/goals/' + goalId + '/apple-health';
  const setup = await app.inject({ method: 'POST', url: settings, headers, payload: {} });
  assert.equal(setup.statusCode, 201, setup.body);
  const { endpoint: shortcut, token } = setup.json();
  const endpoint = api + '/integrations/apple-health/steps';
  const upload = (payload: object, key = token) => app.inject({ method: 'POST', url: endpoint,
    headers: key ? { authorization: 'Bearer ' + key } : {}, payload });
  const day = { date: '2027-01-09', steps: 8000, measuredAt: '2027-01-09T15:00:00Z' };
  // Keep the measurements ordered independently of the day on which CI runs.
  const measuredAt = '2020-01-09T15:00:00Z';
  const initial = { ...day, measuredAt };
  assert.equal((await upload({ days: [initial] }, '')).statusCode, 401);
  assert.equal((await upload({ days: [initial] }, 'a'.repeat(43))).statusCode, 401);
  assert.equal((await upload({ days: [initial, initial] })).statusCode, 400);
  const imported = await upload({ days: [initial] });
  assert.equal(imported.statusCode, 200, imported.body);
  assert.equal(imported.json().processed, 1);
  const later = { ...initial, steps: 7900, measuredAt: '2020-01-09T16:00:00Z' };
  assert.equal((await upload({ days: [later] })).json().processed, 1);
  assert.equal((await upload({ days: [initial] })).json().processed, 0);
  async function read() {
    const response = await app.inject({ url: api + '/goals?year=2027&date=2027-01-09', headers });
    assert.equal(response.statusCode, 200);
    return response.json().goals.find((item: { id: string }) => item.id === goalId);
  }
  assert.equal((await read()).steps, 7900);
  const exportBody = { data: { metrics: [{ name: 'step_count', units: 'count', data: [
    { date: '2027-01-09 00:00:00 +0300', qty: 8799.6, source: 'iPhone' },
  ] }] } };
  const exported = await upload(exportBody);
  assert.equal(exported.statusCode, 200, exported.body);
  assert.equal((await read()).steps, 8800);
  const manual = await app.inject({ method: 'POST', url: api + '/goals/' + goalId + '/activity', headers,
    payload: { id: randomUUID(), activity: { kind: 'daily', date: day.date, amount: '9100' } } });
  assert.equal(manual.statusCode, 201);
  assert.equal((await read()).steps, 9100);
  const other = await upload({ days: [{ ...initial, date: '2027-01-08', steps: 5200 }] });
  assert.equal(other.statusCode, 200, other.body);
  const future = await upload({ days: [{ ...initial, date: '2027-01-16', steps: 3000 }] });
  assert.equal(future.statusCode, 200, future.body);
  const steps = await app.inject({ url: path, headers });
  assert.equal(steps.statusCode, 200, steps.body);
  const result = steps.json().goals.find((item: { id: string }) => item.id === goalId);
  assert.deepEqual(result.days, { '2027-01-08': 5200, '2027-01-09': 9100 });
  assert.deepEqual(result.targets, [{ ...target, amount: '8000.00' }]);
  assert.equal(result.annual, 14300);
  const night = { date: '2027-01-10 00:00:00 +0400', totalSleep: 7.5, asleep: 0, core: 4.25, deep: 1.25, rem: 2, awake: .2, inBed: 0,
    sleepStart: '2027-01-09 23:40:10 +0400', sleepEnd: '2027-01-10 07:22:00 +0400', source: 'Apple Watch' };
  const sleepMetric = (item: object) => ({ name: 'sleep_analysis', units: 'hr', data: [item] });
  const stepMetric = { ...exportBody.data.metrics[0], data: [{ date: '2027-01-07 00:00:00 +0400', qty: 4100 }] };
  const readSleep = async () => (await app.inject({ url: api + '/health', headers })).json().nights
    .filter((item: { date: string }) => item.date === '2027-01-10');
  assert.equal((await app.inject({ url: api + '/health' })).statusCode, 401);
  const both = await upload({ data: { metrics: [stepMetric, sleepMetric(night)] } });
  assert.equal(both.json().processed, 2, both.body);
  const stored = [{ date: '2027-01-10', asleep: 450, core: 255, deep: 75, rem: 120, awake: 12, start: '23:40', end: '07:22', naps: [] }];
  assert.deepEqual(await readSleep(), stored);
  const cut = { ...night, totalSleep: 7.2, sleepStart: '2027-01-10 00:00:00 +0400' };
  assert.equal((await upload({ data: { metrics: [sleepMetric(cut)] } })).json().processed, 0);
  assert.deepEqual(await readSleep(), stored);
  const segment = { startDate: '2027-01-10 00:00:00 +0400', value: 'Core', qty: 1 };
  assert.equal((await upload({ data: { metrics: [sleepMetric(segment)] } })).statusCode, 400);
  assert.equal((await upload({ data: { metrics: [stepMetric, sleepMetric(segment)] } })).json().processed, 1);
  const pulseDate = '2027-01-10 00:00:00 +0400';
  const pulse = { name: 'heart_rate', units: 'count/min', data: [{ date: pulseDate, Min: 51, Avg: 74.6, Max: 138 }] };
  const resting = { name: 'resting_heart_rate', units: 'count/min', data: [{ date: pulseDate, qty: 61 }] };
  const unused = { name: 'active_energy', units: 'kcal', data: [{ date: pulseDate, qty: 300 }] };
  assert.equal((await upload({ data: { metrics: [unused] } })).statusCode, 400);
  assert.equal((await upload({ data: { metrics: [unused, pulse, resting] } })).json().processed, 2);
  const health = (await app.inject({ url: api + '/health', headers })).json();
  assert.deepEqual(health.pulse.filter((item: { date: string }) => item.date === '2027-01-10'),
    [{ date: '2027-01-10', resting: 61, low: 51, average: 75, high: 138 }]);
  const send = (payload: object, key = token) => app.inject({ method: 'POST', url: shortcut, headers: { authorization: 'Bearer ' + key }, payload });
  const iso = (...dates: string[]) => dates.map(date => date + 'T00:00:00+04:00').join('\n');
  assert.equal((await send({ steps: '1', days: iso('2027-01-12') }, 'a'.repeat(43))).statusCode, 401);
  assert.equal((await send({ steps: '1\n2', days: iso('2027-01-12') })).statusCode, 400);
  const daily = await send({ steps: '300\n8\u00a0124\n5402,7', days: iso('2027-01-11', '2027-01-12', '2027-01-13'),
    pulse: '60\n71,532', pulseDays: iso('2027-01-09', '2027-01-10'), resting: 'x', restingDays: iso('2027-01-10') });
  assert.equal(daily.statusCode, 200, daily.body);
  assert.equal(daily.json().message, 'Шаги записаны, за 13.01: 5403. Пульс записан, за 10.01: 72. Пульс в покое не прочитался.');
  const kept = await pool.query(`SELECT to_char(recorded_on,'YYYY-MM-DD') AS date, steps FROM planner_goal_health_step
    WHERE goal_id=$1 AND recorded_on BETWEEN '2027-01-11' AND '2027-01-13' ORDER BY 1`, [goalId]);
  assert.deepEqual(kept.rows, [{ date: '2027-01-12', steps: 8124 }, { date: '2027-01-13', steps: 5403 }]);
  const hours = (...times: string[]) => times.map(time => time + ':00:00+04:00').join('\n');
  const devices = { steps: '10\n500\n0', days: hours('2027-01-13T10', '2027-01-14T10', '2027-01-14T11'),
    phone: '540\n700', phoneDays: hours('2027-01-14T10', '2027-01-14T12') };
  const merged = await send(devices);
  assert.equal(merged.json().message, 'Шаги записаны, за 14.01: 1200 (часы 500, телефон 1240).', merged.body);
  assert.equal((await send({ phone: devices.phone, phoneDays: devices.phoneDays })).json().message, 'Шаги записаны, за 14.01: 1240 (часы 0, телефон 1240).');
  assert.equal((await send({ ...devices, steps: '1\n500', days: iso('2027-01-13', '2027-01-14') })).statusCode, 400);
  assert.equal((await send({ phone: '1\n2', phoneDays: '2027-01-14\n2027-01-14' })).statusCode, 400);
  const beats = await send({ pulse: '80\n55\n140\n60', pulseDays: hours('2027-01-09T10', '2027-01-10T10', '2027-01-10T11', '2027-01-10T12') });
  assert.equal(beats.json().message, 'Шагов в выгрузке нет. Пульс записан, за 10.01: 55 / 85 / 140.', beats.body);
  const parts = [['In Bed', '08T22:00', '09T09:00'], ['Core', '08T23:00', '09T07:00'], // the cut first night
    ['Awake', '10T23:30', '10T23:40'], ['Core', '10T23:40', '11T03:00'], ['Deep', '11T03:00', '11T04:00'], ['Awake', '11T04:00', '11T04:10'],
    ['REM', '11T04:10', '11T06:40'], ['Core', '11T06:00', '11T07:00'], ['Awake', '11T07:00', '11T07:20'], ['Core', '11T14:00', '11T14:30']];
  const column = (index: number) => parts.map(part => index ? `2027-01-${part[index]}:00+04:00` : part[0]).join('\n');
  const slept = await send({ sleep: column(0), sleepStart: column(1), sleepEnd: column(2) });
  assert.equal(slept.json().message, 'Шагов в выгрузке нет. Сон записан, за 11.01: 7 ч 40 мин.', slept.body);
  const lastNight = (await app.inject({ url: api + '/health', headers })).json().nights;
  assert.deepEqual(lastNight.filter((item: { date: string }) => ['2027-01-09', '2027-01-11'].includes(item.date)),
    [{ date: '2027-01-11', asleep: 460, core: 220, deep: 60, rem: 150, awake: 10, start: '23:40', end: '07:00',
      naps: [{ asleep: 30, start: '14:00', end: '14:30' }] }]);
  assert.equal((await send({ sleep: 'Core\nFoo', sleepStart: column(1), sleepEnd: column(2) })).statusCode, 400);
  const combined = (await app.inject({ url: api + '/health', headers })).json().pulse;
  assert.deepEqual(combined.filter((item: { date: string }) => item.date === '2027-01-10'),
    [{ date: '2027-01-10', resting: 61, low: 55, average: 85, high: 140 }]);
  assert.equal((await app.inject({ method: 'DELETE', url: settings, headers })).statusCode, 204);
  assert.equal((await upload(exportBody)).statusCode, 401);
  assert.equal((await read()).steps, 9100);
});

test('monthly tracker carries goals across years, isolates the mountain totals and counts unchecked past days', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const habitId = randomUUID();
  const creditId = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_goal WHERE id IN ($1,$2)', [habitId, creditId]);
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const route = api + '/goals';
  const habit = { title: 'Практика', kind: 'habit', startsOn: '2024-12-30', color: 'green', emoji: null, unit: null, routine: null };
  const credit = { ...habit, title: 'Кредит', kind: 'entries', unit: '₽' };
  for (const [id, goal] of [[habitId, habit], [creditId, credit]] as const) {
    const response = await app.inject({ method: 'POST', url: route, headers, payload: { id, year: 2024, goal } });
    assert.equal(response.statusCode, 201, response.body);
  }
  const target = await app.inject({ method: 'PUT', url: route + '/' + creditId, headers,
    payload: { version: 1, goal: credit, target: { period: 'year', from: '2025-01-01', amount: '100000' } } });
  assert.equal(target.statusCode, 200, target.body);
  for (const [id, activity] of [
    [creditId, { kind: 'entries', date: '2024-12-31', amount: '6000.01' }],
    [creditId, { kind: 'entries', date: '2025-01-03', amount: '12500.25' }],
    [creditId, { kind: 'entries', date: '2025-02-02', amount: '2500.50' }],
    [habitId, { kind: 'habit', date: '2025-01-02', status: 'done' }],
  ] as const) {
    const response = await app.inject({ method: 'POST', url: route + '/' + id + '/activity', headers, payload: { id: randomUUID(), activity } });
    assert.equal(response.statusCode, 201, response.body);
  }
  async function read(month: string) {
    const response = await app.inject({ url: route + '?month=' + month + '&date=' + month + '-02', headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }
  const december = await read('2024-12');
  assert.equal(december.annual.find((row: { id: string }) => row.id === creditId).amount, 6000.01);
  const january = await read('2025-01');
  const januaryHabit = january.goals.find((row: { id: string }) => row.id === habitId);
  assert.equal(januaryHabit.dayActivity.status, 'done');
  assert.deepEqual(januaryHabit.progress, { amount: null, dates: ['2025-01-02'], done: 1, skipped: 30 });
  assert.equal(january.goals.find((row: { id: string }) => row.id === creditId).progress.amount, 12500.25);
  const february = await read('2025-02');
  assert.equal(february.annual.find((row: { id: string }) => row.id === creditId).amount, 15000.75);
  assert.equal(february.annual.find((row: { id: string }) => row.id === creditId).target, 100000);
  const monthlyTarget = await app.inject({ method: 'PUT', url: route + '/' + creditId, headers,
    payload: { version: 2, goal: credit, target: { period: 'month', from: '2025-01-03', amount: '85000' } } });
  assert.equal(monthlyTarget.statusCode, 200, monthlyTarget.body);
  const savings = (await read('2025-02')).money.find((row: { id: string }) => row.id === creditId);
  assert.equal(savings.months.length, 12);
  assert.deepEqual(savings.months.slice(0, 3), [
    { month: '2025-01', amount: 12500.25, target: 85000 },
    { month: '2025-02', amount: 2500.50, target: 85000 },
    { month: '2025-03', amount: 0, target: 85000 },
  ]);
  assert.equal(savings.amount, 15000.75);
  assert.equal(savings.target, 1020000);
  const monthFacts = await app.inject({ url: route + '/' + creditId + '/activity?month=2025-01', headers });
  assert.equal(monthFacts.json().year.amount, '15000.75');
  const stop = await app.inject({ method: 'PATCH', url: route + '/' + habitId + '/tracking', headers,
    payload: { version: 1, stopsOn: '2025-01-04' } });
  assert.equal(stop.statusCode, 204, stop.body);
  const stopped = await read('2025-02');
  assert.equal(stopped.goals.some((row: { id: string }) => row.id === habitId), false);
  const historical = stopped.annual.find((row: { id: string }) => row.id === habitId);
  assert.deepEqual([historical.done, historical.skipped], [1, 2]);
  const afterStop = await app.inject({ method: 'POST', url: route + '/' + habitId + '/activity', headers,
    payload: { id: randomUUID(), activity: { kind: 'habit', date: '2025-01-04', status: 'done' } } });
  assert.equal(afterStop.statusCode, 400);
});

test('emotion days keep mixed moods private, isolated by year and protected from stale writes', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const date = '2024-02-29';
  const route = api + '/emotions';
  t.after(async () => {
    await pool.query('DELETE FROM planner_emotion_day WHERE recorded_on=$1', [date]);
    await app.close();
  });
  assert.equal((await app.inject({ url: route + '?year=2024' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'PUT', url: route + '/' + date, headers: { origin }, payload: {
    emotions: ['Радость'], version: 0,
  } })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const write = (emotions: string[], version: number, selected = date, note?: string) => app.inject({
    method: 'PUT', url: route + '/' + selected, headers, payload: { emotions, version, note },
  });
  const read = async (year: number) => {
    const response = await app.inject({ url: route + '?year=' + year, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().days.find((item: { date: string }) => item.date === date);
  };
  assert.equal((await write(['Радость'], 0, '2023-02-29')).statusCode, 400);
  assert.equal((await write(['Незнакомая эмоция'], 0)).statusCode, 400);
  assert.equal((await write(['Радость', 'Радость'], 0)).statusCode, 400);
  const emotions = ['Радость', 'Восторг', 'Нежность', 'Тревога'];
  const mixed = await write(emotions, 0);
  assert.equal(mixed.statusCode, 200, mixed.body);
  assert.deepEqual(await read(2024), { date, emotions, note: '', version: 1 });
  assert.equal(await read(2025), undefined);
  assert.equal((await write(['Гнев'], 0)).statusCode, 409);
  assert.deepEqual((await write([], 1)).json(), { date, emotions: [], note: '', version: 2 });
  assert.equal((await write(['Гнев'], 1)).statusCode, 409);
  assert.deepEqual((await write([], 2, date, '  Гуляла у моря\n')).json(), { date, emotions: [], note: 'Гуляла у моря', version: 3 });
  assert.equal((await write([], 3, date, 'я'.repeat(2001))).statusCode, 400);
  assert.deepEqual((await write(['Радость'], 3)).json(), { date, emotions: ['Радость'], note: 'Гуляла у моря', version: 4 });
  assert.equal((await write(['Радость'], 4, date, '')).json().note, '');
});

test('cycle marks recalculate private calendar forecasts through the end of windows that start inside the two-month horizon', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin, now: () => Temporal.Instant.from('2089-12-21T10:00:00Z') });
  const marked = ['2089-10-23', '2089-10-24', '2089-10-25', '2089-11-20', '2089-11-21', '2089-11-22',
    '2089-12-18', '2089-12-19', '2089-12-20'];
  const historical = '2089-12-01';
  t.after(async () => {
    await pool.query('DELETE FROM planner_cycle_ovulation_history WHERE starts_on=$1', [historical]);
    await pool.query('DELETE FROM planner_cycle_day WHERE recorded_on=ANY($1::date[])', [marked]);
    await app.close();
  });
  const route = api + '/cycle';
  assert.equal((await app.inject({ url: route + '?year=2089' })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const write = (date: string, value: boolean) => app.inject({ method: 'PUT', url: route + '/' + date, headers, payload: { marked: value } });
  for (const date of marked) assert.equal((await write(date, true)).statusCode, 204);
  assert.equal((await write(marked[0], true)).statusCode, 204);
  assert.equal((await write('2089-12-22', true)).statusCode, 400);

  await pool.query('INSERT INTO planner_cycle_ovulation_history(starts_on,ends_on) VALUES ($1,$2)', [historical, '2089-12-07']);
  const past = await app.inject({ url: route + '?year=2089', headers });
  assert.ok(past.json().bands.some((band: { kind: string; date: string; endDate: string }) =>
    band.kind === 'ovulationHistory' && band.date === historical && band.endDate === '2089-12-07'));
  const pastCalendar = await app.inject({ url: api + '/months/2089-12', headers });
  assert.ok(pastCalendar.json().cycle.some((band: { kind: string }) => band.kind === 'recorded'));
  assert.ok(pastCalendar.json().cycle.every((band: { kind: string }) => band.kind !== 'ovulationHistory'));

  const next = await app.inject({ url: api + '/months/2090-01', headers });
  const { cycle } = next.json();
  assert.ok(cycle.some((band: { kind: string; date: string; endDate: string }) =>
    band.kind === 'ovulationForecast' && band.date === '2089-12-27' && band.endDate === '2090-01-02'));
  assert.ok(cycle.some((band: { kind: string; date: string }) => band.kind === 'periodForecast' && band.date === '2090-01-15'));
  const tracking = await app.inject({ url: route + '?year=2090', headers });
  assert.equal(tracking.statusCode, 200);
  assert.equal(tracking.json().bands.filter((band: { kind: string }) => band.kind === 'periodForecast').length, 2);
  assert.ok(tracking.json().bands.every((band: { date: string }) => band.date <= '2090-02-21'));
  assert.ok(tracking.json().bands.some((band: { kind: string; date: string; endDate: string }) =>
    band.kind === 'ovulationForecast' && band.date === '2090-02-21' && band.endDate === '2090-02-27'));

  for (const date of marked.slice(-3)) assert.equal((await write(date, false)).statusCode, 204);
  assert.ok((await app.inject({ url: route + '?year=2090', headers })).json().bands.every(
    (band: { kind: string }) => band.kind === 'recorded'));
  const guest = await app.inject({ url: api + '/public/schedule?month=2090-01' });
  assert.equal(guest.statusCode, 200);
  assert.equal('cycle' in guest.json(), false);
  assert.equal(guest.body.includes('ovulationForecast'), false);
});

test('the calendar keeps the ovulation window of the current cycle whole while its days pass', () => {
  const marks = ['2026-10-25', '2026-10-26', '2026-10-27', '2026-11-22', '2026-11-23', '2026-11-24', '2026-12-18', '2026-12-19', '2026-12-20'];
  const windows = (today: string, history?: []) => cycleBands(marks, Temporal.PlainDate.from(today), history)
    .filter(band => band.kind.startsWith('ovulation') && band.endDate >= '2026-12-18' && band.date < '2027-01-10');
  const [whole] = windows('2026-12-21');
  for (const today of ['2026-12-28', '2026-12-29', whole.endDate, '2027-01-05', '2027-01-16']) assert.deepEqual(windows(today), [whole]);
  // The tracker still splits the same window into passed and coming days.
  const split = windows('2026-12-29', []);
  assert.deepEqual(split.map(band => band.kind), ['ovulationHistory', 'ovulationForecast']);
  assert.deepEqual([split[0].date, split[0].endDate, split[1].date, split[1].endDate], [whole.date, '2026-12-28', '2026-12-29', whole.endDate]);
});

test('weight returns the lowest reading of every day up to today with the configured height', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const savedHeight = process.env.PLANNER_HEIGHT_CM;
  process.env.PLANNER_HEIGHT_CM = '165';
  const app = await buildApp({ origin, now: () => Temporal.Instant.from('2091-02-01T22:00:00Z') });
  if (savedHeight === undefined) delete process.env.PLANNER_HEIGHT_CM; else process.env.PLANNER_HEIGHT_CM = savedHeight;
  const fixtures = [
    { date: '2090-10-10', time: '2090-10-10T10:00:00Z', kilograms: 72.8 },
    { date: '2090-10-10', time: '2090-10-10T12:00:00Z', kilograms: 72.3 },
    { date: '2091-02-02', time: '2091-02-01T21:15:00Z', kilograms: 69.5 },
    { date: '2091-02-02', time: '2091-02-01T21:45:00Z', kilograms: 69.9 },
    { date: '2091-02-03', time: '2091-02-02T21:30:00Z', kilograms: 70 },
  ].map(item => ({ ...item, id: randomUUID() }));
  t.after(async () => {
    await pool.query('DELETE FROM planner_weight_measurement WHERE id=ANY($1::uuid[])', [fixtures.map(item => item.id)]);
    await app.close();
  });
  const route = api + '/weight';
  assert.equal((await app.inject({ url: route })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  for (const item of fixtures) await pool.query(`
    INSERT INTO planner_weight_measurement(id,recorded_on,measured_at,kilograms) VALUES ($1,$2,$3,$4)
  `, [item.id, item.date, item.time, item.kilograms]);
  const response = await app.inject({ url: route, headers });
  assert.equal(response.statusCode, 200, response.body);
  const { today, height, days } = response.json();
  assert.deepEqual([today, height], ['2091-02-02', 165]);
  assert.deepEqual(days.slice(-2), [{ date: '2090-10-10', kilograms: 72.3 }, { date: '2091-02-02', kilograms: 69.5 }]);
});

test('body mass index status follows the table at its boundaries', () => {
  // At a height of 100 cm the index equals the weight.
  const label = (value: number) => bodyMassIndex(value, 100).label;
  assert.deepEqual([18.4, 18.5, 24.9, 25, 29.9, 30, 34.9, 35, 39.9, 40].map(label), [
    'Недостаточная масса', 'Нормальная масса', 'Нормальная масса', 'Избыточная масса', 'Избыточная масса',
    'Ожирение I степени', 'Ожирение I степени', 'Ожирение II степени', 'Ожирение II степени', 'Ожирение III степени']);
  assert.equal(bodyMassIndex(60, 165).value, 22);
});

test('Picooc ingestion is authenticated and idempotent and updates weight history in Moscow time', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const token = randomBytes(32).toString('base64url');
  const app = await buildApp({ origin,
    now: () => Temporal.Instant.from('2027-01-01T12:00:00Z'),
    picoocTokenDigest: createHash('sha256').update(token).digest('hex'),
  });
  const id = randomUUID();
  const secondId = randomUUID();
  t.after(async () => {
    await pool.query('DELETE FROM planner_weight_measurement WHERE id IN ($1,$2)', [id, secondId]);
    await pool.query('DELETE FROM planner_picooc_receipt WHERE id IN ($1,$2)', [id, secondId]);
    await app.close();
  });
  const url = api + '/integrations/picooc/measurements';
  const payload = { id, kilograms: 72.35, measuredAt: '2026-12-31T21:15:00Z', source: 'picooc_mini_lite' };
  const submit = (body: object, key = token) => app.inject({
    method: 'POST', url, headers: { authorization: 'Bearer ' + key }, payload: body,
  });
  assert.equal((await submit(payload, randomBytes(32).toString('base64url'))).statusCode, 401);
  assert.equal((await submit({ ...payload, kilograms: 72.31 })).statusCode, 400);
  const responses = await Promise.all([submit(payload), submit(payload)]);
  assert.deepEqual(responses.map(response => response.statusCode).sort(), [200, 201]);
  assert.equal((await submit({ ...payload, kilograms: 72.40 })).statusCode, 409);
  assert.equal((await submit({ ...payload, id: secondId, measuredAt: '2026-12-31T21:16:00Z' })).statusCode, 201);

  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const history = api + '/weight/measurements';
  const items = (await app.inject({ url: history + '?year=2027', headers })).json().measurements;
  assert.deepEqual(items.filter((item: { id: string }) => (item.id === id || item.id === secondId)).map(
    (item: { id: string; source: string }) => [item.id, item.source]),
  [[secondId, 'picooc_mini_lite'], [id, 'picooc_mini_lite']]);
  const weight = (await app.inject({ url: api + '/weight', headers })).json();
  assert.ok(weight.days.some((row: { date: string; kilograms: number }) => row.date === '2027-01-01' && row.kilograms === 72.35));
  assert.equal((await app.inject({ method: 'PUT', url: history + '/' + id, headers,
    payload: { kilograms: 72.50, measuredAt: payload.measuredAt, version: 1 } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: history + '/' + id, headers,
    payload: { version: 2 } })).statusCode, 204);
  assert.equal((await submit(payload)).statusCode, 200);
  const deleted = await pool.query('SELECT id FROM planner_weight_measurement WHERE id=$1', [id]);
  assert.equal(deleted.rowCount, 0);
});

test('Telegram shares private events and public availability and rechecks an overlapping booking', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin, now: () => Temporal.Instant.from('2092-03-01T12:00:00Z') });
  const blockerId = randomUUID();
  const title = 'Telegram ' + randomUUID();
  const date = '2092-03-05';
  const baseId = Date.now();
  t.after(async () => {
    await pool.query('DELETE FROM planner_event WHERE id=$1 OR title=$2', [blockerId, title]);
    await pool.query('DELETE FROM planner_telegram_command WHERE update_id BETWEEN $1 AND $2', [baseId, baseId + 3]);
    await app.close();
  });
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  assert.equal(login.statusCode, 200);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const draft: Draft = {
    intent: 'create_event', title, date, time: '19:00', newDate: null, newTime: null,
    durationMinutes: 120, allDay: false, question: null,
  };
  const create = () => executeTelegramCommand(baseId, draft, true);
  const first = await create();
  assert.equal(first.buttons?.[0].callback_data, `save:${baseId}:1`);
  assert.equal((await pool.query('SELECT id FROM planner_event WHERE title=$1', [title])).rowCount, 0);
  const blocker = { title: 'Private conflict', kind: 'timed', date, startTime: '20:00', endTime: '22:00', color: 'green' };
  const written = await app.inject({ method: 'POST', url: api + '/events', headers, payload: { id: blockerId, event: blocker } });
  assert.equal(written.statusCode, 201);
  const changed = await telegramDecision(baseId, 'save', 1);
  assert.match(changed.text, /Расписание изменилось/);
  assert.equal(changed.buttons?.[0].callback_data, `save:${baseId}:2`);
  assert.match((await telegramDecision(baseId, 'save', 1)).text, /новом сообщении/);
  assert.match((await telegramDecision(baseId, 'save', 2)).text, /Добавила/);
  assert.deepEqual(await create(), await create());
  assert.equal((await pool.query('SELECT id FROM planner_event WHERE title=$1', [title])).rowCount, 1);
  assert.ok((await executeTelegramCommand(baseId + 1, { ...draft, intent: 'agenda' })).text.includes(title));
  const month = await app.inject({ url: api + '/months/2092-03', headers });
  assert.ok((month.json().entries as Entry[]).some(entry => entry.title === title));
  const guest = await app.inject({ url: api + '/public/schedule?month=2092-03' });
  assert.equal(guest.statusCode, 200);
  assert.ok(!guest.body.includes(title) && !guest.body.includes(blocker.title));
  assert.deepEqual(guest.json().days.find((day: { date: string }) => day.date === date).intervals,
    [{ start: '19:00', end: '22:00' }]);
  assert.match((await telegramDecision(baseId, 'undo')).text, /отменено/);
  assert.equal((await pool.query('SELECT id FROM planner_event WHERE title=$1', [title])).rowCount, 0);
});

test('Telegram finds events across Russian case endings, confirms the match and reverts moves and cancellations', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const tag = randomUUID().slice(0, 8);
  const title = `Встреча с Вероникой ${tag}`;
  const baseId = Date.now() + 1000;
  t.after(async () => {
    await pool.query('DELETE FROM planner_event WHERE title=$1', [title]);
    await pool.query('DELETE FROM planner_telegram_command WHERE update_id BETWEEN $1 AND $2', [baseId, baseId + 9]);
  });
  const stored = async () => (await pool.query(
    "SELECT to_char(starts_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD HH24:MI') AS start FROM planner_event WHERE title=$1", [title]
  )).rows.map(row => row.start);
  const draft: Draft = {
    intent: 'create_event', title, date: '2092-04-10', time: '19:00', newDate: null, newTime: null,
    durationMinutes: 60, allDay: false, question: null,
  };
  const vacation = randomUUID();
  await pool.query(`INSERT INTO planner_event(id,title,kind,starts_on,ends_on,color,notes,unavailable_from,unavailable_through)
    VALUES ($1,'Отпуск','period','2092-04-01','2092-04-20','green','','2092-04-01','2092-04-20')`, [vacation]);
  t.after(() => pool.query('DELETE FROM planner_event WHERE id=$1', [vacation]));
  assert.match((await executeTelegramCommand(baseId, { ...draft, durationMinutes: null })).text, /Добавила.*10 апреля 2092.*19:00–20:00/);

  const spoken = { ...draft, title: `встречу с Вероникой ${tag}`, time: null, durationMinutes: null };
  const move = await executeTelegramCommand(baseId + 1, { ...spoken, intent: 'move_event', newDate: '2092-04-11' });
  assert.match(move.text, /Перенести/);
  assert.deepEqual(await stored(), ['2092-04-10 19:00']);
  assert.match((await telegramDecision(baseId + 1, 'save', 1)).text, /Перенесла/);
  assert.deepEqual(await stored(), ['2092-04-11 19:00']);
  assert.match((await telegramDecision(baseId + 1, 'undo')).text, /отменено/);
  assert.deepEqual(await stored(), ['2092-04-10 19:00']);

  const cancel = { ...spoken, intent: 'cancel_event' as const };
  await executeTelegramCommand(baseId + 2, cancel);
  assert.match((await telegramDecision(baseId + 2, 'skip')).text, /Пропустила/);
  assert.deepEqual(await stored(), ['2092-04-10 19:00']);
  await executeTelegramCommand(baseId + 3, cancel);
  assert.match((await telegramDecision(baseId + 3, 'save', 1)).text, /Отменила/);
  assert.deepEqual(await stored(), []);
  assert.match((await telegramDecision(baseId + 3, 'undo')).text, /отменено/);
  assert.deepEqual(await stored(), ['2092-04-10 19:00']);
  assert.match((await executeTelegramCommand(baseId + 4, { ...cancel, title: 'стоматолог' })).text, /не нашла/);
});

test('Telegram events reuse a familiar emoji and color and otherwise keep the suggested emoji', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const word = 'процедура' + randomUUID().replaceAll('-', '').slice(0, 8);
  const baseId = Date.now() + 2000;
  t.after(async () => {
    await pool.query('DELETE FROM planner_event WHERE title LIKE $1', [`%${word}%`]);
    await pool.query('DELETE FROM planner_telegram_command WHERE update_id BETWEEN $1 AND $2', [baseId, baseId + 9]);
  });
  const draft: Draft = {
    intent: 'create_event', title: word, date: '2092-06-10', time: '10:00', newDate: null, newTime: null,
    durationMinutes: null, allDay: false, emoji: '🏦', question: null,
  };
  const look = async (title: string) => (await pool.query('SELECT emoji, color FROM planner_event WHERE title=$1', [title])).rows[0];
  assert.match((await executeTelegramCommand(baseId, draft)).text, /🏦/);
  assert.deepEqual(await look(word), { emoji: '🏦', color: 'violet' });
  await pool.query("UPDATE planner_event SET emoji='💅', color='green' WHERE title=$1", [word]);
  const similar = `${word} у Ани`;
  await executeTelegramCommand(baseId + 1, { ...draft, title: similar, time: '12:00' });
  assert.deepEqual(await look(similar), { emoji: '💅', color: 'green' });
  assert.match((await executeTelegramCommand(baseId + 2, { ...draft, intent: 'agenda' })).text, /💅/);
  const untimed = await executeTelegramCommand(baseId + 3, { ...draft, title: `${word} праздник`, time: null });
  assert.ok(!untimed.clarify && /Добавила/.test(untimed.text), untimed.text);
  assert.equal((await pool.query('SELECT kind FROM planner_event WHERE title=$1', [`${word} праздник`])).rows[0].kind, 'note');
});

test('a rephrased event title is kept and an invented one is not', () => {
  const heard = 'Тридцать первого декабря мы празднуем Новый год у Ани с Денисом.';
  assert.ok(groundedTitle(heard, 'празднование Нового года у Ани с Денисом'));
  assert.ok(groundedTitle('перенеси йогу на среду', 'йога'));
  assert.ok(groundedTitle('завтра ТО', 'ТО'));
  assert.ok(!groundedTitle('поставь у меня на завтра в 14', 'встреча у врача'));
});

test('Telegram morning digest goes out once from 9:00 Moscow time and retries after a failed send', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const id = randomUUID(), vacation = randomUUID();
  const clear = () => pool.query("DELETE FROM planner_telegram_digest WHERE day IN ('2092-07-10','2092-07-11')");
  await clear();
  t.after(async () => { await clear(); await pool.query('DELETE FROM planner_event WHERE id=ANY($1::uuid[])', [[id, vacation]]); });
  await pool.query(`INSERT INTO planner_event(id,title,kind,starts_on,ends_on,starts_at,ends_at,color,emoji,notes)
    VALUES ($1,'Банк','timed','2092-07-10','2092-07-10','2092-07-10T11:00:00Z','2092-07-10T12:00:00Z','violet','🏦','')`, [id]);
  await pool.query(`INSERT INTO planner_event(id,title,kind,starts_on,ends_on,color,emoji,notes)
    VALUES ($1,'Отпуск','period','2092-07-01','2092-07-20','green','🏝️','')`, [vacation]);
  const texts: string[] = [];
  const send = async (answer: { text: string }) => { texts.push(answer.text); };
  const at = (value: string) => Temporal.Instant.from(value);
  await sendDueDigests(send, at('2092-07-10T05:59:00Z'));
  assert.equal(texts.length, 0);
  await assert.rejects(sendDueDigests(async () => { throw new Error('offline'); }, at('2092-07-10T06:00:00Z')));
  await sendDueDigests(send, at('2092-07-10T06:01:00Z'));
  await sendDueDigests(send, at('2092-07-10T06:02:00Z'));
  await sendDueDigests(send, at('2092-07-11T09:00:00Z'));
  assert.equal(texts.length, 1);
  assert.match(texts[0], /Доброе утро! Сегодня .*10 июля[^]*🏦 Банк · 14:00–15:00/);
  assert.doesNotMatch(texts[0], /Отпуск/);
});

test('Telegram sends one picture of evening care jars from 20:00 Moscow time, following the eight-day cycle', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const days = ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'];
  const clear = () => pool.query("DELETE FROM planner_telegram_digest WHERE kind='care' AND day = ANY($1::date[])", [days]);
  await clear();
  t.after(clear);
  const photos: string[] = [];
  const send = async (answer: { photo?: string }) => { if (answer.photo) photos.push(answer.photo); };
  const at = (day: string, time: string) => Temporal.Instant.from(`${day}T${time}:00+03:00`);
  await sendDueDigests(send, at(days[0], '19:59'));
  assert.equal(photos.length, 0);
  await assert.rejects(sendDueDigests(async () => { throw new Error('offline'); }, at(days[0], '20:00')));
  for (const day of days) for (const time of ['20:01', '20:02']) await sendDueDigests(send, at(day, time));
  assert.deepEqual(photos.map(url => url.split('?')[0]), [6, 7, 0, 1, 2, 3, 4, 5, 6].map(n => `https://verairvin.com/cosmetics/evening-${n}.png`));
});

test('Telegram answers what to put on the face with the picture for the asked day and time', () => {
  const ask = (intent: Draft['intent'], date: string | null, now: string) => {
    const answer = careAnswer({ intent, date }, Temporal.Instant.from(`${now}:00+03:00`));
    return answer && [answer.photo?.match(/cosmetics\/(.+)\.png\?at=\d+$/)?.[1], answer.text];
  };
  assert.deepEqual(ask('care', '2026-12-28', '2026-12-28T22:23'), ['evening-7', '']);
  assert.deepEqual(ask('care', null, '2026-12-28T09:00'), ['morning', '']);
  assert.deepEqual(ask('care_evening', '2026-12-28', '2026-12-28T09:00'), ['evening-7', '']);
  assert.deepEqual(ask('care', '2026-12-29', '2026-12-29T01:00'), ['evening-7', '']);
  assert.deepEqual(ask('care', '2026-12-29', '2026-12-28T22:23'), ['evening-0', '29 декабря, вечер']);
  assert.deepEqual(ask('care_morning', '2026-12-29', '2026-12-28T22:23'), ['morning', '29 декабря, утро']);
  assert.equal(ask('agenda', '2026-12-28', '2026-12-28T22:23'), null);
});

test('Telegram looks up periods, events, tracker numbers and marks habits without the language model seeing them', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const now = Temporal.Now.plainDateISO('Europe/Moscow');
  const soon = now.add({ days: 20 }).toString();
  const before = now.subtract({ days: 20 }).toString();
  const word = 'Лоокапум';
  const habit = randomUUID();
  const night = '2091-05-02';
  const clear = async () => {
    await pool.query('DELETE FROM planner_event WHERE title LIKE $1', [word + '%']);
    await pool.query('DELETE FROM planner_telegram_command WHERE update_id=0');
    await pool.query('DELETE FROM planner_goal WHERE id=$1', [habit]);
    await pool.query('DELETE FROM planner_sleep WHERE day BETWEEN $1 AND $2', ['2091-05-01', '2091-05-03']);
  };
  await clear();
  t.after(clear);
  for (const day of [before, soon]) await pool.query(`INSERT INTO planner_event(id,title,kind,starts_on,ends_on,color,notes)
    VALUES ($1,$2,'note',$3,$3,'green','')`, [randomUUID(), word + ' приём', day]);
  await pool.query(`INSERT INTO planner_goal(id,title,kind,year,starts_on,color) VALUES ($1,$2,'habit',$3,$4,'green')`,
    [habit, word + 'cube', now.subtract({ days: 7 }).year, now.subtract({ days: 7 }).toString()]);
  await pool.query(`INSERT INTO planner_sleep(day,asleep,core,deep,rem,awake,started_at,ended_at,updated_at)
    VALUES ($1,450,300,80,70,10,'2091-05-01 23:30','2091-05-02 07:10',now())`, [night]);
  const ask = (draft: Partial<Draft>) => executeTelegramCommand(0, { intent: 'talk', title: null, date: null, time: null, newDate: null,
    newTime: null, durationMinutes: null, allDay: false, question: null, ...draft });
  assert.equal((await ask({ reply: 'Привет!' })).text, 'Привет!');
  assert.match((await ask({ intent: 'find_event', title: word })).text, /Впереди:\n• Лоокапум приём[^]*В прошлый раз:\n• Лоокапум приём/);
  assert.match((await ask({ intent: 'find_event', title: 'Нетакогослова' })).text, /Не нашла/);
  assert.match((await ask({ intent: 'move_event', title: word + ' приём', newDate: now.add({ days: 21 }).toString() })).text, /Лоокапум приём/);
  assert.match((await ask({ intent: 'cancel_event', title: 'Нетакогослова' })).text, /Не нашла/);
  const week = (await ask({ intent: 'agenda', date: soon, until: now.add({ days: 21 }).toString() })).text;
  assert.match(week, /Лоокапум приём/);
  for (const metrics of [['sleep'], ['steps'], ['pulse'], ['weight'], ['habits'], ['emotions'], ['goals']] as Draft['metrics'][]) {
    assert.ok((await ask({ intent: 'tracker', metrics, date: night, until: '2091-05-03' })).text);
  }
  assert.match((await ask({ intent: 'tracker', metrics: ['sleep'], date: night })).text, /7 ч 30 мин \(23:30–07:10\)/);
  const marked = await ask({ intent: 'mark_habit', title: word + 'cube' });
  assert.match(marked.text, /^Отметила: Лоокапумcube/);
  assert.match((await ask({ intent: 'tracker', metrics: ['habits'] })).text, /Лоокапумcube: сделано/);
  assert.match((await ask({ intent: 'mark_habit', title: word, date: now.add({ days: 1 }).toString() })).text, /Заранее/);
});

test('cycle status names the day and phase and never treats a late period as PMS', () => {
  const start = Temporal.PlainDate.from('2026-08-01');
  const marks = [0, 28, 56, 84].flatMap(offset => [0, 1, 2, 3, 4].map(day => start.add({ days: offset + day }).toString()));
  const last = start.add({ days: 84 });
  const on = (day: number) => cycleStatus(marks, last.add({ days: day - 1 }))!;
  const phases = [[1, 'period'], [5, 'period'], [6, 'follicular'], [10, 'ovulation'], [16, 'ovulation'], [17, 'luteal'],
    [22, 'pms'], [28, 'pms'], [29, 'late'], [33, 'late']] as const;
  for (const [day, phase] of phases) assert.deepEqual([on(day).day, on(day).phase], [day, phase]);
  assert.match(cycleMessage(on(22)), /начался ПМС[^]*22-й день[^]*через 7 дней/);
  assert.match(cycleMessage(on(23)), /бушуют гормоны/);
  assert.match(cycleMessage(on(29)), /начинаются сегодня/);
  assert.match(cycleMessage(on(31)), /ожидались 2 дня назад/);
  for (let day = 1; day <= 40; day++) {
    const message = cycleMessage(on(day));
    assert.match(message, /🍽 Питание\n[^\n]{20,}\n\n🏋️ Тренировка\n[^\n]{20,}/);
    assert.doesNotMatch(message, /undefined|NaN/);
    assert.ok(message.length < 4096);
  }
  assert.notEqual(cycleMessage(on(23)).split('🍽')[1], cycleMessage(on(24)).split('🍽')[1]);
  assert.equal(cycleStatus([], last), null);
  assert.equal(cycleStatus(marks.slice(0, 5), start)?.phase, 'unknown');
});

test('Telegram evening questions cover only empty trackers and toggle marks in place', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const date = Temporal.Now.plainDateISO('Europe/Moscow').toString();
  const [open, filled] = [randomUUID(), randomUUID()];
  const before = (await pool.query('DELETE FROM planner_emotion_day WHERE recorded_on=$1 RETURNING emotions, version', [date])).rows[0];
  t.after(async () => {
    await pool.query('DELETE FROM planner_goal WHERE id = ANY($1::uuid[])', [[open, filled]]);
    await pool.query('DELETE FROM planner_emotion_day WHERE recorded_on=$1', [date]);
    if (before) await pool.query('INSERT INTO planner_emotion_day(recorded_on,emotions,version) VALUES ($1,$2,$3)', [date, before.emotions, before.version]);
  });
  for (const id of [open, filled]) await pool.query(
    "INSERT INTO planner_goal(id,title,kind,year,starts_on,color) VALUES ($1,$2,'habit',$3,$4,'green')", [id, 'Привычка ' + id, Number(date.slice(0, 4)), date]);
  await pool.query("INSERT INTO planner_goal_activity(id,goal_id,kind,recorded_on,status) VALUES ($1,$2,'habit',$3,'done')", [randomUUID(), filled, date]);
  const origin = process.env.PLANNER_ORIGIN;
  process.env.PLANNER_ORIGIN = 'https://planner.test';
  t.after(() => { if (origin === undefined) delete process.env.PLANNER_ORIGIN; else process.env.PLANNER_ORIGIN = origin; });
  const asked = JSON.stringify(await trackerQuestions(date));
  assert.ok(asked.includes(open) && !asked.includes(filled) && asked.includes(`/calendar/emotions?date=${date}`));

  const button = `habit:${date}:${open}`;
  assert.ok(Buffer.byteLength(button) <= 64);
  const status = async () => (await pool.query('SELECT status FROM planner_goal_activity WHERE goal_id=$1', [open])).rows.map(row => row.status);
  assert.match(JSON.stringify(await toggleHabit(button, [button], true)), /✅ Привычка[^]*emotions/);
  assert.deepEqual(await status(), ['done']);
  await toggleHabit(button, [button], true);
  assert.deepEqual(await status(), []);
  await pool.query("INSERT INTO planner_emotion_day(recorded_on,emotions,version) VALUES ($1,'{Радость}',1)", [date]);
  assert.ok(!JSON.stringify(await trackerQuestions(date)).includes('emotions'));
  assert.equal(await toggleHabit(`habit:2020-01-01:${open}`, [button], true), null);
  assert.equal(await toggleHabit(`habit:${date}:${randomUUID()}`, [button], true), null);
});

test('Telegram Mini App reaches only emotions and the to-do list with fresh launch data signed for the owner', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const date = '2091-03-04';
  const saved = { ...process.env };
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '123:fixture', TELEGRAM_OWNER_ID: '42' });
  const app = await buildApp({ origin });
  t.after(async () => {
    for (const key of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_OWNER_ID']) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    await pool.query('DELETE FROM planner_emotion_day WHERE recorded_on=$1', [date]);
    await app.close();
  });
  const sign = (user: number, age = 0, token = '123:fixture') => {
    const fields = new URLSearchParams({ query_id: 'q', signature: 'third-party', user: JSON.stringify({ id: user, first_name: 'Тест & Co' }),
      auth_date: String(Math.floor(Date.now() / 1000) - age) });
    const secret = createHmac('sha256', 'WebAppData').update(token).digest();
    const text = [...fields].map(([key, value]) => `${key}=${value}`).sort().join('\n');
    fields.set('hash', createHmac('sha256', secret).update(text).digest('hex'));
    return 'tma ' + fields.toString();
  };
  const read = async (authorization: string, path = '/emotions?year=2091') =>
    (await app.inject({ url: api + path, headers: { authorization } })).statusCode;
  assert.equal(await read(sign(42)), 200);
  for (const rejected of [sign(7), sign(42, 90_000), sign(42, 0, '123:other'), sign(42).replace('42', '43'), 'tma ', '']) {
    assert.equal(await read(rejected), 401);
  }
  for (const path of ['/months/2091-03', '/cycle?year=2091', '/goals/catalog', '/calendar-settings']) assert.equal(await read(sign(42), path), 401);
  const written = await app.inject({ method: 'PUT', url: api + '/emotions/' + date, headers: { origin, authorization: sign(42) },
    payload: { version: 0, emotions: ['Радость', 'Нежность'] } });
  assert.equal(written.statusCode, 200);
  assert.equal(await read(sign(42), '/todo'), 200);
  assert.equal(await read(sign(7), '/todo'), 401);
  process.env.TELEGRAM_BOT_TOKEN = '';
  assert.equal(await read(sign(42)), 401);
});

test('reminders asked for in the chat arrive once at the named Moscow time', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const clear = () => pool.query('DELETE FROM planner_reminder');
  await clear();
  const base = 910_000_000_000 + Math.floor(Math.random() * 1e9);
  let update = base;
  t.after(async () => {
    await clear();
    await pool.query("DELETE FROM planner_event WHERE title='Лоокапумник'");
    await pool.query('DELETE FROM planner_telegram_command WHERE update_id BETWEEN $1 AND $2', [base, base + 100]);
  });
  const at = (value: string) => Temporal.Instant.from(value + ':00+03:00');
  const now = at('2092-07-10T15:00');
  const add = (draft: Partial<Draft>) => addReminder(update++, { intent: 'remind', title: null, date: null, time: null, newDate: null,
    newTime: null, durationMinutes: null, allDay: false, question: null, ...draft }, now);
  const sent: string[] = [];
  const send = async (answer: { text: string }) => { sent.push(answer.text); };
  const text = 'Позвонить';
  for (const [draft, expected] of [
    [{ reminder: { text, inMinutes: 20 } }, /сегодня в 15:20/],
    [{ reminder: { text }, date: '2092-07-11', time: '09:00' }, /завтра в 09:00/],
    [{ reminder: { text }, time: '14:00' }, /завтра в 14:00/],
    [{ reminder: { text }, date: '2092-07-10' }, /сегодня в 18:00/],
    [{ reminder: { text }, date: '2092-07-15' }, /15 июля 2092.* в 10:00/],
    [{ reminder: { text, repeat: 'day' }, time: '14:00' }, /каждый день в 14:00/],
    [{ reminder: { text, repeat: 'day' } }, /каждый день в 10:00/],
    [{ reminder: { text }, date: '2092-07-10', time: '14:00' }, /уже прошло/],
    [{ reminder: { text } }, /Когда/],
    [{ date: '2092-07-11' }, /О чём/],
    [{ reminder: { text, beforeMinutes: 60 }, title: 'Нетакогослова' }, /Не нашла/],
  ] as [Partial<Draft>, RegExp][]) assert.match((await add(draft)).text, expected);
  await clear();

  await executeTelegramCommand(update++, { intent: 'create_event', title: 'Лоокапумник', date: '2092-07-12', time: '19:00', newDate: null,
    newTime: null, durationMinutes: 60, allDay: false, question: null });
  assert.match((await add({ reminder: { text: 'Скоро', beforeMinutes: 60 }, title: 'лоокапумник', date: '2092-07-12' })).text, /12 июля 2092.* в 18:00/);
  await clear();

  await add({ reminder: { text: 'Пирог', inMinutes: 20 } });
  await add({ reminder: { text: 'Таблетки', repeat: 'day' }, time: '16:00' });
  assert.match((await showReminders(now)).text, /Пирог · сегодня в 15:20\n• Таблетки · каждый день в 16:00/);
  await sendDueReminders(send, at('2092-07-10T15:19'));
  assert.deepEqual(sent, []);
  await assert.rejects(sendDueReminders(async () => { throw new Error('offline'); }, at('2092-07-10T15:20')));
  await sendDueReminders(send, at('2092-07-10T15:21'));
  await sendDueReminders(send, at('2092-07-10T15:22'));
  assert.deepEqual(sent.splice(0), ['⏰ Пирог']);
  await sendDueReminders(send, at('2092-07-10T16:00'));
  await sendDueReminders(send, at('2092-07-10T16:01'));
  await sendDueReminders(send, at('2092-07-12T18:00'));
  await sendDueReminders(send, at('2092-07-13T15:59'));
  assert.equal(sent.length, 2);
  assert.match(sent[1], /⏰ Таблетки[^]*с опозданием/);
  assert.match((await cancelReminder('маникюр', false, now)).text, /Не нашла/);
  assert.match((await cancelReminder('таблетки', false, now)).text, /Больше не напомню/);
  const listed = await executeTelegramCommand(update++, { intent: 'remind', reminder: { text: 'Лоокапумлампа' }, title: null, date: null, time: null,
    newDate: null, newTime: null, durationMinutes: null, allDay: false, question: null });
  assert.match(listed.text, /Записала в список: Лоокапумлампа[^]*напиши когда/);
  assert.match((await telegramDecision(update - 1, 'undo')).text, /из списка/);
  const undone = update;
  await add({ reminder: { text }, date: '2092-07-15' });
  assert.match((await telegramDecision(undone, 'undo')).text, /убрала/);
  assert.match((await showReminders(now)).text, /нет/);
});

test('to-do items from the chat are saved once and can be taken back', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const update = 900_000_000_000 + Math.floor(Math.random() * 1e9);
  const word = 'Лоокапумдело';
  t.after(async () => {
    await pool.query('DELETE FROM planner_todo WHERE title LIKE $1', [word + '%']);
    await pool.query('DELETE FROM planner_telegram_command WHERE update_id=$1', [update]);
  });
  const ask = (todos: string[]) => executeTelegramCommand(update, { intent: 'todo', todos, title: null, date: null, time: null,
    newDate: null, newTime: null, durationMinutes: null, allDay: false, question: null }, true);
  const saved = async () => (await pool.query('SELECT title FROM planner_todo WHERE title LIKE $1 ORDER BY created_at DESC', [word + '%'])).rows.map(row => row.title);
  const added = await ask([word + ' один', word + ' два']);
  assert.match(added.text, /Записала в список:\n• Лоокапумдело один\n• Лоокапумдело два/);
  assert.ok(JSON.stringify(added.keyboard).includes('undo:' + update));
  assert.match((await ask([word + ' один'])).text, /уже обработана/);
  assert.deepEqual(await saved(), [word + ' один', word + ' два']);
  assert.match((await ask([])).text, /В списке дел:[^]*Лоокапумдело один/);
  assert.match((await telegramDecision(update, 'undo')).text, /Убрала/);
  assert.deepEqual(await saved(), []);
  assert.match((await telegramDecision(update, 'undo')).text, /не действует/);
});

test('to-do items move below the open ones when done and can be reopened or removed', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const app = await buildApp({ origin });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  t.after(async () => {
    await pool.query('DELETE FROM planner_todo WHERE id = ANY($1)', [ids]);
    await app.close();
  });
  assert.equal((await app.inject({ url: api + '/todo' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: api + '/todo', headers: { origin }, payload: { id: ids[0], title: 'Чужое' } })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password: 'test-fixture-passphrase' } });
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const send = async (method: 'POST' | 'PUT' | 'DELETE', path: string, payload?: object) =>
    (await app.inject({ method, url: api + '/todo' + path, headers, payload })).statusCode;
  const order = async () => (await app.inject({ url: api + '/todo', headers })).json().items
    .map((item: { id: typeof ids[number] }) => ids.indexOf(item.id)).filter((index: number) => index >= 0);
  for (const [index, id] of ids.entries()) assert.equal(await send('POST', '', { id, title: `  Дело ${index} ` }), 204);
  assert.equal(await send('POST', '', { id: ids[0], title: 'Повтор' }), 204);
  for (const title of ['  ', 'я'.repeat(201)]) assert.equal(await send('POST', '', { id: randomUUID(), title }), 400);
  assert.deepEqual(await order(), [2, 1, 0]);
  assert.equal(await send('PUT', '/' + ids[2], { done: true }), 204);
  assert.deepEqual(await order(), [1, 0, 2]);
  assert.equal(await send('PUT', '/' + ids[1], { done: true }), 204);
  assert.deepEqual(await order(), [0, 1, 2]);
  assert.equal(await send('PUT', '/' + ids[2], { done: false }), 204);
  assert.deepEqual(await order(), [2, 0, 1]);
  assert.equal(await send('DELETE', '/' + ids[1]), 204);
  assert.equal(await send('PUT', '/' + ids[1], { done: false }), 404);
  assert.deepEqual(await order(), [2, 0]);
});

test('phrases about periods are understood locally', () => {
  const today = Temporal.PlainDate.from('2026-12-25'); // Friday
  const read = (text: string, pending?: 'mark' | 'unmark') => {
    const intent = parseCycleText(text, today, pending);
    if (!intent) return null;
    if (intent.kind === 'end') return 'end ' + intent.last.toString().slice(5);
    return 'dates' in intent ? `${intent.kind} ${intent.problem ?? intent.dates.map(date => date.toString().slice(5)).join(' ')}` : intent.kind;
  };
  const cases: [string, string | null][] = [
    ['У меня начались месячные', 'mark 12-25'],
    ['месячные', 'mark 12-25'],
    ['месячные начались вчера', 'mark 12-24 12-25'],
    ['Месячные пришли 2 дня назад', 'mark 12-23 12-24 12-25'],
    ['месячные начались в среду', 'mark 12-23 12-24 12-25'],
    ['отметь месячные вчера', 'mark 12-24'],
    ['отметь месячные за 20 и 21 декабря', 'mark 12-20 12-21'],
    ['отметь месячные с 20 по 23 декабря', 'mark 12-20 12-21 12-22 12-23'],
    ['поставь месячные 20-22 декабря', 'mark 12-20 12-21 12-22'],
    ['месячные с 30 ноября по 2 декабря', 'mark 11-30 12-01 12-02'],
    ['месячные с 23 декабря', 'mark 12-23 12-24 12-25'],
    ['отметь месячные 24.12', 'mark 12-24'],
    ['сними месячные за сегодня', 'unmark 12-25'],
    ['убери отметку о месячных за 20 и 21 декабря', 'unmark 12-20 12-21'],
    ['сними месячные с 20 по 22 декабря', 'unmark 12-20 12-21 12-22'],
    ['убери месячные', 'unmark 12-25'],
    ['месячные не начались', 'unmark 12-25'],
    ['вчера месячных не было', 'unmark 12-24'],
    ['убери месячные за декабрь', 'unmark missing'],
    ['месячные начнутся завтра, отметь', 'mark future'],
    ['отметь месячные с 1 по 25 декабря', 'mark long'],
    ['какой у меня день цикла?', 'status'],
    ['когда у меня месячные', 'status'],
    ['месячные закончились', 'end 12-24'],
    ['месячные закончились 23 декабря', 'end 12-23'],
    ['поставь завтра в 14:00 поход в банк', null],
    ['завтра в 19 лекция из цикла про искусство', null],
  ];
  for (const [text, expected] of cases) assert.equal(read(text), expected, text);
  assert.equal(read('за 20 декабря', 'unmark'), 'unmark 12-20');
  assert.equal(read('завтра в 12 стоматолог', 'unmark'), null);
});

test('cycle phrases without spaces from speech recognition are understood locally', () => {
  const today = Temporal.PlainDate.from('2026-12-28');
  for (const phrase of ['Какой у меня сегодня день цикла?', 'Месячные начались вчера.', 'Отметь месячные с 20 по 23 декабря', 'Сними месячные за сегодня',
    'Когда следующие месячные?', 'У меня уже пмс?', 'Месячные закончились', 'Месячные начались два дня назад']) {
    const glued = phrase.replaceAll(' ', '');
    assert.ok(isGlued(glued), phrase);
    assert.equal(separateKnownWords(glued), phrase);
    assert.deepEqual(parseCycleText(separateKnownWords(glued), today), parseCycleText(phrase, today));
  }
  for (const other of ['Завтрав19лекцияизциклапроискусство', 'Чтоуменязавтра?', 'ДобавьстоматологавпятницувполдеНь']) {
    assert.ok(isGlued(other));
    assert.equal(parseCycleText(separateKnownWords(other), today), null);
  }
  for (const normal of ['что завтра?', 'йога', 'завтра в 19:00 достопримечательности']) assert.equal(isGlued(normal), false);
  assert.ok(sameLetters('Что у меня завтра?', 'Чтоуменязавтра?'));
  assert.equal(sameLetters('Что у меня сегодня?', 'Чтоуменязавтра?'), false);
});

test('Telegram marks and clears period days and undo touches only what changed', async t => {
  assert.match(process.env.PLANNER_DB_NAME ?? '', /_test$/, 'Use a dedicated test database.');
  await migrate();
  const today = Temporal.PlainDate.from('1950-05-05');
  const baseId = Date.now() + 3000;
  const clear = () => pool.query("DELETE FROM planner_cycle_day WHERE recorded_on BETWEEN '1950-05-01' AND '1950-05-31'");
  await clear();
  t.after(async () => {
    await clear();
    await pool.query('DELETE FROM planner_telegram_command WHERE update_id BETWEEN $1 AND $2', [baseId, baseId + 9]);
  });
  const stored = async () => (await pool.query(
    "SELECT to_char(recorded_on,'DD') AS day FROM planner_cycle_day WHERE recorded_on BETWEEN '1950-05-01' AND '1950-05-31' ORDER BY 1")).rows.map(row => row.day).join(' ');
  const say = (offset: number, text: string) => executeCycleCommand(baseId + offset, parseCycleText(text, today)!, today);
  assert.match((await say(0, 'месячные')).text, /5 мая/);
  assert.match((await say(1, 'месячные начались 3 мая')).text, /3–4 мая/);
  assert.equal(await stored(), '03 04 05');
  await say(1, 'месячные начались 3 мая');
  assert.match((await say(2, 'отметь месячные 4 мая')).text, /уже отмечены/);
  await telegramDecision(baseId + 1, 'undo');
  assert.equal(await stored(), '05');
  assert.match((await say(3, 'сними месячные')).text, /Сняла/);
  assert.equal(await stored(), '');
  assert.match((await telegramDecision(baseId + 3, 'undo')).text, /вернула/);
  assert.equal(await stored(), '05');
  assert.match((await telegramDecision(baseId + 3, 'undo')).text, /не действует/);
  const later = Temporal.PlainDate.from('1950-05-10');
  assert.match((await executeCycleCommand(baseId + 4, parseCycleText('месячные закончились', later)!, later)).text, /6–9 мая/);
  assert.equal(await stored(), '05 06 07 08 09');
});

test('a lost planner database is told apart from a failed query', async () => {
  const closed = new Pool({ host: '127.0.0.1', port: 1 });
  const refused = await closed.query('SELECT 1').catch((error: unknown) => error);
  await closed.end();
  assert.equal(databaseUnavailable(refused), true);
  assert.equal(databaseUnavailable(new Error('Connection terminated unexpectedly')), true);
  const invalid = await pool.query('SELECT missing_column').catch((error: unknown) => error);
  assert.equal(databaseUnavailable(invalid), false);
  await migrate();
  assert.equal(await schemaReady(), true);
});
