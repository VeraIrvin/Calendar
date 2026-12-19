import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';

export const zone = 'Europe/Moscow';
export const colors = ['violet', 'rose', 'green', 'blue', 'amber'] as const;
export type Color = typeof colors[number];
export const day = z.iso.date();
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const eventInput = z.object({
  title: z.string().trim().min(1).max(120),
  kind: z.enum(['timed', 'note', 'period']),
  date: day,
  endDate: day.optional(),
  startTime: time.optional(),
  endTime: time.optional(),
  color: z.enum(colors),
  notes: z.string().trim().max(2000).optional(),
}).strict().superRefine((entry, context) => {
  const end = entry.endDate ?? entry.date;
  if (end < entry.date) context.addIssue({ code: 'custom', message: 'Дата окончания раньше начала.' });
  if (entry.kind === 'timed') {
    if (!entry.startTime || !entry.endTime) {
      context.addIssue({ code: 'custom', message: 'Укажи время начала и окончания.' });
    } else if (end === entry.date && entry.endTime <= entry.startTime) {
      context.addIssue({ code: 'custom', message: 'Время окончания должно быть позже начала.' });
    }
  }
});

export type EventInput = z.infer<typeof eventInput>;
export type Entry = Omit<EventInput, 'endDate'> & { id: string; version: number; endDate: string };
export const today = () => Temporal.Now.plainDateISO(zone);

export function monthGrid(value: string) {
  const first = Temporal.PlainDate.from(value + '-01');
  const start = first.subtract({ days: first.dayOfWeek - 1 });
  const count = Math.ceil((first.dayOfWeek - 1 + first.daysInMonth) / 7) * 7;
  return Array.from({ length: count }, (_, index) => start.add({ days: index }));
}

export function asInstant(date: string, localTime: string) {
  return Temporal.PlainDateTime.from(`${date}T${localTime}`).toZonedDateTime(zone).toInstant().toString();
}

export function visibleEnd(entry: Entry) {
  if (entry.kind === 'timed' && entry.endTime === '00:00') {
    return Temporal.PlainDate.from(entry.endDate).subtract({ days: 1 }).toString();
  }
  return entry.endDate;
}
