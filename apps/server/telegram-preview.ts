// Runs the bot by itself against a local copy of the calendar.
const database = process.env.TELEGRAM_CALENDAR_DB_NAME;
if (!database) throw new Error('Укажи TELEGRAM_CALENDAR_DB_NAME.');
process.env.PLANNER_DB_NAME = database;
const { migrate } = await import('./db.js');
const { runTelegramBot } = await import('./telegram-bot.js');
const { loadTrips } = await import('./trips.js');
loadTrips();
await migrate();
await runTelegramBot(new AbortController().signal);
export {};
