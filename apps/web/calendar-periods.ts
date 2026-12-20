import type { Entry } from '../../packages/domain/calendar.js';

export function placePeriods(entries: Entry[]) {
  const laneEnds: string[] = [];
  return entries.filter(entry => entry.kind === 'period')
    .sort((a, b) => a.date.localeCompare(b.date) || b.endDate.localeCompare(a.endDate) || a.id.localeCompare(b.id))
    .map(entry => {
      const vacant = laneEnds.findIndex(end => end < entry.date);
      const lane = vacant < 0 ? laneEnds.length : vacant;
      laneEnds[lane] = entry.endDate;
      return { entry, lane };
    });
}
