/** One night, filed under the day of waking up. Minutes; start and end are wall-clock times on the phone. */
export type SleepNight = {
  date: string; asleep: number; core: number; deep: number; rem: number; awake: number; start: string; end: string;
};

export function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + ' ч', (minutes % 60 || !hours) && minutes % 60 + ' мин'].filter(Boolean).join(' ');
}

/** Beats per minute; the resting pulse and the range of the day come as separate metrics, so either can be missing. */
export type PulseDay = { date: string; resting: number | null; low: number | null; average: number | null; high: number | null };

export function average(values: (number | null)[]) {
  const known = values.filter(value => value !== null);
  return known.length ? Math.round(known.reduce((sum, value) => sum + value, 0) / known.length) : null;
}
