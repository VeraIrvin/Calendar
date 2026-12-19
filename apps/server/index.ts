import { buildApp } from './app.js';
import { migrate, pool } from './db.js';

const origin = process.env.PLANNER_ORIGIN ?? 'http://127.0.0.1:5173';
await migrate();
const initialSeed = process.env.PLANNER_INITIAL_PASSWORD_HASH_B64;
if (initialSeed) {
  const initialHash = Buffer.from(initialSeed, 'base64').toString('utf8');
  const username = process.env.PLANNER_INITIAL_USERNAME;
  if (!username || !/^[a-z0-9._-]{3,48}$/.test(username) || !initialHash.startsWith('$argon2id$')) {
    throw new Error('Invalid initial owner configuration.');
  }
  await pool.query(`
    INSERT INTO planner_owner (id, username, password_hash) VALUES (1,$1,$2)
    ON CONFLICT (id) DO NOTHING
  `, [username, initialHash]);
}
const app = await buildApp({ origin, web: process.env.NODE_ENV === 'production', log: true });
await app.listen({ host: process.env.PLANNER_HOST ?? '127.0.0.1', port: Number(process.env.PLANNER_PORT ?? 3000) });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => pool.end());
  });
}
