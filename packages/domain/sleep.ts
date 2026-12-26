/** One night, filed under the day of waking up. Minutes; start and end are wall-clock times on the phone. */
export type SleepNight = {
  date: string; asleep: number; core: number; deep: number; rem: number; awake: number; start: string; end: string;
};

export function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + ' ч', (minutes % 60 || !hours) && minutes % 60 + ' мин'].filter(Boolean).join(' ');
}

export const averageSleep = (nights: Pick<SleepNight, 'asleep'>[]) =>
  nights.length ? Math.round(nights.reduce((sum, night) => sum + night.asleep, 0) / nights.length) : 0;
