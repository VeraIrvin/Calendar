import { buildApp } from './app.js';
import { migrate, pool } from './db.js';
import { runTelegramBot } from './telegram-bot.js';
import { setTimeout as delay } from 'node:timers/promises';

const origin = process.env.PLANNER_ORIGIN ?? 'http://127.0.0.1:5173';
const originAliases = (process.env.PLANNER_ORIGIN_ALIASES ?? '').split(',').map(value => value.trim()).filter(Boolean);
for (let attempt = 0; ; attempt++) {
  try {
    await migrate();
    break;
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (attempt === 14 || (code !== 'ECONNREFUSED' && code !== '57P03')) throw error;
    await delay(2000);
  }
}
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
const app = await buildApp({ origin, originAliases, web: process.env.NODE_ENV === 'production', log: true });
await app.listen({ host: process.env.PLANNER_HOST ?? '127.0.0.1', port: Number(process.env.PLANNER_PORT ?? 3000) });
const stop = new AbortController();
const bot = process.env.TELEGRAM_BOT_ENABLED === '1' ? runTelegramBot(stop.signal) : undefined;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stop.abort();
    void Promise.all([app.close(), bot]).then(() => pool.end());
  });
}
