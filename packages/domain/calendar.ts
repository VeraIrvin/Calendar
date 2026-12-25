import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';

/** The home time zone. Use zoneAt() for anything the owner reads or writes, because she may be travelling. */
export const zone = 'Europe/Moscow';
export const tripsInput = z.array(z.object({
  from: z.iso.datetime(), until: z.iso.datetime(),
  zone: z.string().regex(/^[A-Za-z_]+(?:\/[A-Za-z_+-]+)+$/).refine(name => {
    try { Temporal.Now.zonedDateTimeISO(name); return true; } catch { return false; }
  }),
  label: z.string().trim().min(1).max(40),
}).strict().refine(trip => Date.parse(trip.from) < Date.parse(trip.until)));
export type Trip = z.infer<typeof tripsInput>[number];
let trips: Trip[] = [];
export function setTrips(value: Trip[]) { trips = value; }
export const listTrips = () => trips;
const between = (instant: Temporal.Instant, trip: Trip) =>
  Temporal.Instant.compare(instant, trip.from) >= 0 && Temporal.Instant.compare(instant, trip.until) < 0;
const tripAt = (instant: Temporal.Instant) => trips.find(trip => between(instant, trip));
export const zoneAt = (instant: Temporal.Instant) => tripAt(instant)?.zone ?? zone;
/** The city of the trip, or null at home. */
export const placeAt = (instant: Temporal.Instant) => tripAt(instant)?.label ?? null;
export const localTime = (instant: Temporal.Instant) => instant.toZonedDateTimeISO(zoneAt(instant));
export const colors = ['violet', 'rose', 'pink', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'gray'] as const;
export type Color = typeof colors[number];
export const intensities = ['soft', 'normal', 'strong'] as const;
export type Intensity = typeof intensities[number];
const intensityInput = z.enum(intensities);
export const day = z.iso.date();
export const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const emojiInput = z.string().trim().min(1).max(32)
  .refine(value => [...graphemes.segment(value)].length === 1 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value), 'Выбери один эмодзи.');
export const nameOrEmojiMessage = 'Укажи название или выбери эмодзи.';
export const eventInput = z.object({
  title: z.string().trim().max(120),
  kind: z.enum(['timed', 'note', 'period']),
  date: day,
  endDate: day.optional(),
  startTime: time.optional(),
  endTime: time.optional(),
  unavailability: z.object({ from: day, through: day }).strict().nullish(),
  color: z.enum(colors),
  intensity: intensityInput.optional(),
  emoji: emojiInput.nullish(),
  notes: z.string().trim().max(2000).optional(),
}).strict().superRefine((entry, context) => {
  const end = entry.endDate ?? entry.date;
  if (end < entry.date) context.addIssue({ code: 'custom', message: 'Дата окончания раньше начала.' });
  const unavailable = entry.unavailability;
  if (unavailable && (entry.kind === 'timed' || unavailable.from < entry.date || unavailable.through < unavailable.from ||
      unavailable.through > (entry.kind === 'note' ? entry.date : end))) {
    context.addIssue({ code: 'custom', message: 'Недоступность должна быть в пределах дат пометки или периода.' });
  }
  if (entry.kind === 'timed') {
    if (!entry.startTime || !entry.endTime) {
      context.addIssue({ code: 'custom', message: 'Укажи время начала и окончания.' });
    } else if (end === entry.date && entry.endTime <= entry.startTime) {
      context.addIssue({ code: 'custom', message: 'Время окончания должно быть позже начала.' });
    }
  }
});

export type EventInput = z.infer<typeof eventInput>;
export const oneOffInput = eventInput.refine(event => !!(event.title || event.emoji), nameOrEmojiMessage);
const weekdaysInput = z.array(z.number().int().min(1).max(7)).min(1).max(7)
  .refine(items => new Set(items).size === items.length);
const monthDaysInput = z.array(z.number().int().min(1).max(31)).min(1).max(31)
  .refine(items => new Set(items).size === items.length);
export const maxWeekInterval = 2_147_483_647;
export const weekIntervalInput = z.number().int().min(1).max(maxWeekInterval);
export const recurrenceInput = z.object({
  weekdays: weekdaysInput.optional(), weekInterval: weekIntervalInput.optional(), monthDays: monthDaysInput.optional(),
  weekendToFriday: z.boolean().optional(),
}).strict().refine(value =>
  value.monthDays ? !value.weekdays && value.weekInterval === undefined : !!value.weekdays && !value.weekendToFriday,
  'Выбери дни недели или числа месяца.');
export const markerInput = z.object({ emoji: emojiInput.nullable(), color: z.enum(colors), intensity: intensityInput.optional() }).strict();
export const seriesEventInput = eventInput.refine(event => event.kind === 'note'
  ? (event.endDate ?? event.date) === event.date && !event.startTime && !event.endTime
  : event.kind === 'timed' && durationMinutes(event) > 0 && durationMinutes(event) <= 1440,
  'Событие в серии должно длиться не более суток.');
export const seriesInput = recurrenceInput.safeExtend({ event: seriesEventInput, marker: markerInput })
  .refine(series => !!(series.event.title || series.marker.emoji), nameOrEmojiMessage);
export type SeriesInput = z.infer<typeof seriesInput>;
export type Entry = Omit<EventInput, 'endDate'> & {
  id: string; version: number; endDate: string;
  calendarMarker?: 'payday' | 'birthday';
  series?: { id: string; originalDate: string; weekdays: number[]; weekInterval: number; monthDays?: number[];
    weekendToFriday?: boolean; emoji: string | null };
};
export const eventLabel = (entry: Entry) => entry.title || entry.series?.emoji || entry.emoji || 'Событие';
export const today = () => localTime(Temporal.Now.instant()).toPlainDate();
export const mondayOf = (date: Temporal.PlainDate) => date.subtract({ days: date.dayOfWeek - 1 });

export function monthGrid(value: string) {
  const first = Temporal.PlainDate.from(value + '-01');
  const start = first.subtract({ days: first.dayOfWeek - 1 });
  const count = Math.ceil((first.dayOfWeek - 1 + first.daysInMonth) / 7) * 7;
  return Array.from({ length: count }, (_, index) => start.add({ days: index }));
}

/** Reads a wall-clock time in the zone where the owner is at that moment. */
export function asInstant(date: string, time: string) {
  const wall = Temporal.PlainDateTime.from(`${date}T${time}`);
  const home = wall.toZonedDateTime(zone).toInstant();
  for (const trip of trips) {
    const away = wall.toZonedDateTime(trip.zone).toInstant();
    // The clock repeats an hour on the way back. Such times are taken as home time once the trip is over.
    if (Temporal.Instant.compare(away, trip.from) >= 0 && Temporal.Instant.compare(home, trip.until) < 0) return away.toString();
  }
  return home.toString();
}

export function durationMinutes(event: EventInput) {
  if (!event.startTime || !event.endTime) return 0;
  return (Temporal.Instant.from(asInstant(event.endDate ?? event.date, event.endTime)).epochMilliseconds -
    Temporal.Instant.from(asInstant(event.date, event.startTime)).epochMilliseconds) / 60000;
}

export function endAfter(date: string, time: string, minutes: number) {
  const end = localTime(Temporal.Instant.from(asInstant(date, time)).add({ minutes }));
  return { endDate: end.toPlainDate().toString(), endTime: end.toPlainTime().toString({ smallestUnit: 'minute' }) };
}

export function visibleEnd(entry: Entry) {
  if (entry.kind === 'timed' && entry.endTime === '00:00') {
    return Temporal.PlainDate.from(entry.endDate).subtract({ days: 1 }).toString();
  }
  return entry.endDate;
}
