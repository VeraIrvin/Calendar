export function placePeriods<T extends { id: string; date: string; endDate: string }>(entries: T[]) {
  const laneEnds: string[] = [];
  return entries.toSorted((a, b) => a.date.localeCompare(b.date) || b.endDate.localeCompare(a.endDate) || a.id.localeCompare(b.id))
    .map(entry => {
      const vacant = laneEnds.findIndex(end => end < entry.date);
      const lane = vacant < 0 ? laneEnds.length : vacant;
      laneEnds[lane] = entry.endDate;
      return { entry, lane };
    });
}
