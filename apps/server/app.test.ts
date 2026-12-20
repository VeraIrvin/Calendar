import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { Temporal } from '@js-temporal/polyfill';
import { buildApp } from './app.js';
import { migrate, pool } from './db.js';
import { asInstant, monthGrid } from '../../packages/domain/calendar.js';
import type { Entry } from '../../packages/domain/calendar.js';

const origin = 'http://127.0.0.1:5173';
const api = '/calendar/api/v1';
after(() => pool.end());

test('month starts on Monday and timestamps are interpreted in Moscow', () => {
  const dates = monthGrid('2027-01');
  assert.equal(dates[0].toString(), '2026-12-28');
  assert.equal(dates.at(-1)?.toString(), '2027-01-31');
  assert.equal(asInstant('2027-01-01', '00:30'), '2026-12-31T21:30:00Z');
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
