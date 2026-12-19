import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { buildApp } from './app.js';
import { migrate, pool } from './db.js';
import { asInstant, monthGrid } from '../../packages/domain/calendar.js';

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
  const app = await buildApp({ origin });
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
  const login = await app.inject({ method: 'POST', url: api + '/auth/login',
    headers: { origin }, payload: { username: 'tester', password } });
  assert.equal(login.statusCode, 200);
  assert.match(String(login.headers['set-cookie']), /HttpOnly/);
  const headers = { origin, cookie: login.cookies[0].name + '=' + login.cookies[0].value };
  const entry = { title: 'Встреча', kind: 'timed', date: '2027-01-02', startTime: '12:00', endTime: '13:00', color: 'violet' };
  const jsonHeaders = { ...headers, 'content-type': 'application/json' };
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers: jsonHeaders,
    payload: { id, event: { ...entry, endTime: '11:00' } } })).statusCode, 400);
  const first = await app.inject({ method: 'POST', url: api + '/events', headers, payload: { id, event: entry } });
  assert.equal(first.statusCode, 201);
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers, payload: { id, event: entry } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: api + '/events', headers,
    payload: { id: period, event: { title: 'Период', kind: 'period', date: '2026-12-20', endDate: '2027-01-03', color: 'blue' } } })).statusCode, 201);
  const read = await app.inject({ url: calendar, headers });
  assert.equal(read.statusCode, 200);
  assert.equal(read.json().entries.find((row: { id: string }) => row.id === id).startTime, '12:00');
  assert.ok(read.json().entries.some((row: { id: string }) => row.id === period));
  assert.equal((await app.inject({ method: 'PUT', url: api + '/events/' + id, headers,
    payload: { version: 1, event: { ...entry, title: 'Изменено' } } })).json().version, 2);
  assert.equal((await app.inject({ method: 'DELETE', url: api + '/events/' + id, headers, payload: { version: 1 } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'DELETE', url: api + '/events/' + id, headers, payload: { version: 2 } })).statusCode, 204);
  assert.equal((await app.inject({ method: 'POST', url: api + '/auth/logout', headers })).statusCode, 204);
  assert.equal((await app.inject({ url: calendar, headers })).statusCode, 401);
});
