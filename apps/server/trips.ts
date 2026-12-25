import { listTrips, setTrips, tripsInput, zone } from '../../packages/domain/calendar.js';

/** Trips are personal, so they live in the environment of the server and not in the repository. */
export function loadTrips(value = process.env.PLANNER_TRIPS) {
  let parsed: unknown;
  try { parsed = JSON.parse(value || '[]'); } catch { parsed = undefined; }
  const input = tripsInput.safeParse(parsed);
  if (!input.success) throw new Error('PLANNER_TRIPS must be a JSON list of {from, until, zone, label}.');
  setTrips(input.data);
}

/** SQL for the local wall-clock time of a timestamptz column. Values come from the validated configuration. */
export function wallClock(column: string) {
  const cases = listTrips().map(trip =>
    `WHEN ${column} >= '${trip.from}' AND ${column} < '${trip.until}' THEN '${trip.zone}'`).join(' ');
  return `to_char(${column} AT TIME ZONE ${cases ? `CASE ${cases} ELSE '${zone}' END` : `'${zone}'`}, 'HH24:MI')`;
}
