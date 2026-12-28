import { Temporal } from '@js-temporal/polyfill';

export type CycleKind = 'recorded' | 'periodForecast' | 'ovulationHistory' | 'ovulationForecast';
export type CycleRange = { date: string; endDate: string };
export type CycleBand = CycleRange & { id: string; kind: CycleKind };
export const cycleLabels: Record<CycleKind, string> = {
  recorded: 'Менструация',
  periodForecast: 'Прогноз менструации',
  ovulationHistory: 'Прошлое окно овуляции',
  ovulationForecast: 'Ориентировочное окно овуляции',
};

export const cycleEmoji = (kind: CycleKind) => kind === 'ovulationHistory' || kind === 'ovulationForecast' ? '💧' : '🩸';

function band(kind: CycleKind, first: Temporal.PlainDate, last: Temporal.PlainDate): CycleBand {
  return { id: kind + ':' + first.toString(), kind, date: first.toString(), endDate: last.toString() };
}

function median(values: number[]) {
  const ordered = values.toSorted((a, b) => a - b);
  return Math.round((ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2);
}

function periodRuns(days: string[]) {
  const runs: { first: Temporal.PlainDate; last: Temporal.PlainDate }[] = [];
  for (const key of days) {
    const date = Temporal.PlainDate.from(key);
    const previous = runs.at(-1);
    if (previous?.last.add({ days: 1 }).equals(date)) previous.last = date;
    else runs.push({ first: date, last: date });
  }
  return runs;
}

/** Median cycle and period lengths, or null when the marks are too few or too old for a forecast. */
function estimate(runs: ReturnType<typeof periodRuns>, current: Temporal.PlainDate) {
  const recent = runs.slice(-7);
  const latest = recent.at(-1);
  if (!latest || recent.length < 3 || Temporal.PlainDate.compare(latest.last, current.subtract({ months: 2 })) < 0) return null;
  const length = median(recent.slice(1).map((run, index) => recent[index].first.until(run.first).days));
  const duration = median(recent.map(run => run.first.until(run.last).days + 1));
  return length <= duration ? null : { latest, length, duration };
}

export type CycleStatus = { day: number } & ({ phase: 'unknown' } | {
  phase: 'period' | 'follicular' | 'ovulation' | 'luteal' | 'pms' | 'late';
  phaseDay: number; next: Temporal.PlainDate; daysToNext: number;
});
const pmsDays = 7;

export function cycleStatus(days: string[], current: Temporal.PlainDate): CycleStatus | null {
  const runs = periodRuns(days);
  const latest = runs.at(-1);
  if (!latest) return null;
  const day = latest.first.until(current).days + 1;
  const forecast = estimate(runs, current);
  if (!forecast) return { day, phase: 'unknown' };
  const next = latest.first.add({ days: forecast.length });
  const daysToNext = current.until(next).days;
  const periodDays = Math.max(forecast.duration, latest.first.until(latest.last).days + 1);
  const status = { day, next, daysToNext };
  if (day <= periodDays) return { ...status, phase: 'period', phaseDay: day };
  if (daysToNext <= 0) return { ...status, phase: 'late', phaseDay: 1 - daysToNext };
  if (daysToNext <= pmsDays) return { ...status, phase: 'pms', phaseDay: pmsDays - daysToNext + 1 };
  if (daysToNext < 13) return { ...status, phase: 'luteal', phaseDay: 13 - daysToNext };
  if (daysToNext <= 19) return { ...status, phase: 'ovulation', phaseDay: 20 - daysToNext };
  return { ...status, phase: 'follicular', phaseDay: day - periodDays };
}

export function cycleBands(days: string[], current: Temporal.PlainDate, history?: CycleRange[]) {
  const runs = periodRuns(days);
  const result = runs.map(({ first, last }) => band('recorded', first, last));
  const yesterday = current.subtract({ days: 1 });
  function pastWindow(first: Temporal.PlainDate, last: Temporal.PlainDate) {
    if (!history || Temporal.PlainDate.compare(first, yesterday) > 0) return;
    if (history.some(item => item.date <= last.toString() && item.endDate >= first.toString())) return;
    if (Temporal.PlainDate.compare(first, last) <= 0) {
      result.push(band('ovulationHistory', first, Temporal.PlainDate.compare(last, yesterday) > 0 ? yesterday : last));
    }
  }
  if (history) {
    for (const item of history) result.push(band('ovulationHistory', Temporal.PlainDate.from(item.date), Temporal.PlainDate.from(item.endDate)));
    for (let index = 1; index < runs.length; index++) {
      const afterPeriod = runs[index - 1].last.add({ days: 1 });
      const { first } = runs[index];
      const windowStart = first.subtract({ days: 19 });
      const windowEnd = first.subtract({ days: 13 });
      pastWindow(Temporal.PlainDate.compare(windowStart, afterPeriod) < 0 ? afterPeriod : windowStart, windowEnd);
    }
  }
  const forecastBase = estimate(runs, current);
  if (!forecastBase) return result;
  const { latest, length, duration } = forecastBase;
  const horizon = current.add({ months: 2 });
  function forecast(kind: CycleKind, first: Temporal.PlainDate, last: Temporal.PlainDate) {
    if (Temporal.PlainDate.compare(last, current) < 0 || Temporal.PlainDate.compare(first, horizon) > 0) return;
    result.push(band(kind, Temporal.PlainDate.compare(first, current) < 0 ? current : first, last));
  }
  let previousEnd = latest.last;
  const nextAfterRecorded = latest.first.add({ days: length });
  for (let next = nextAfterRecorded; Temporal.PlainDate.compare(next, horizon.add({ days: 19 })) <= 0;
    next = next.add({ days: length })) {
    // Match the seven-day window used in the existing cycle estimates.
    const windowStart = next.subtract({ days: 19 });
    const windowEnd = next.subtract({ days: 13 });
    const afterPeriod = previousEnd.add({ days: 1 });
    if (Temporal.PlainDate.compare(windowEnd, afterPeriod) >= 0) {
      const first = Temporal.PlainDate.compare(windowStart, afterPeriod) < 0 ? afterPeriod : windowStart;
      const started = next.equals(nextAfterRecorded) && Temporal.PlainDate.compare(first, current) < 0;
      if (started) pastWindow(first, windowEnd);
      // Without the history the window of this cycle stays whole, its passed days must not disappear one by one.
      if (started && !history) result.push(band('ovulationForecast', first, windowEnd));
      else forecast('ovulationForecast', first, windowEnd);
    }
    const end = next.add({ days: duration - 1 });
    if (Temporal.PlainDate.compare(next, latest.last) > 0) forecast('periodForecast', next, end);
    if (Temporal.PlainDate.compare(end, previousEnd) > 0) previousEnd = end;
  }
  return result;
}
