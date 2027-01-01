// Runs the Telegram bot by itself. The database stays with the planner.
import { setTimeout as delay } from 'node:timers/promises';
import { pool, schemaReady } from './db.js';
import { runTelegramBot } from './telegram-bot.js';

const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

let reported = '';
while (!stop.signal.aborted) {
  const problem = await schemaReady().then(
    ready => ready ? '' : 'Планер ещё не обновил базу. Ждём.', () => 'База планера недоступна. Ждём.');
  if (!problem) break;
  if (problem !== reported) console.error(problem);
  reported = problem;
  await delay(5000, undefined, { signal: stop.signal }).catch(() => undefined);
}
if (!stop.signal.aborted) {
  await runTelegramBot(stop.signal);
  // Wrong settings end the bot without a signal: let the service manager show the failure.
  if (!stop.signal.aborted) process.exitCode = 1;
}
await pool.end();
