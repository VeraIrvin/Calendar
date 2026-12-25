import { Temporal } from '@js-temporal/polyfill';
import { asInstant, zone } from './calendar.js';
import type { Entry } from './calendar.js';

type Slot = { start: string; end: string };
export type ScheduleDay = { date: string; allDay: boolean; intervals: Slot[] };
export type PublicSchedule = { month: string; months: string[]; serverTime: string; days: ScheduleDay[] };

/** Guests always see home time, so the page does not reveal a trip. */
export function atHome(entry: Entry): Entry {
  if (entry.kind !== 'timed' || !entry.startTime || !entry.endTime) return entry;
  const [start, end] = [asInstant(entry.date, entry.startTime), asInstant(entry.endDate, entry.endTime)]
    .map(value => Temporal.Instant.from(value).toZonedDateTimeISO(zone));
  const clock = (value: Temporal.ZonedDateTime) => value.toPlainTime().toString({ smallestUnit: 'minute' });
  return { ...entry, date: start.toPlainDate().toString(), startTime: clock(start), endDate: end.toPlainDate().toString(), endTime: clock(end) };
}

export function projectSchedule(first: Temporal.PlainDate, entries: Entry[]): ScheduleDay[] {
  return Array.from({ length: first.daysInMonth }, (_, index) => {
    const date = first.add({ days: index }).toString();
    if (entries.some(({ unavailability }) => unavailability && unavailability.from <= date && date <= unavailability.through)) {
      return { date, allDay: true, intervals: [] };
    }

    const slots: Slot[] = [];
    for (const entry of entries) {
      if (entry.kind !== 'timed' || !entry.startTime || !entry.endTime || date < entry.date || date > entry.endDate) continue;
      const start = date === entry.date ? entry.startTime : '00:00';
      const end = date === entry.endDate ? entry.endTime : '24:00';
      if (start < end) slots.push({ start, end });
    }
    slots.sort((a, b) => a.start.localeCompare(b.start));
    const intervals: Slot[] = [];
    for (const slot of slots) {
      const previous = intervals.at(-1);
      if (!previous || previous.end <= slot.start) intervals.push(slot);
      else if (slot.end > previous.end) previous.end = slot.end;
    }
    return { date, allDay: false, intervals };
  });
}
