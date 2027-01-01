import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { zone } from '../../packages/domain/calendar.js';
import type { Answer } from './telegram-calendar.js';
import type { Draft } from './telegram-intent.js';

const page = 'https://verairvin.com/cosmetics';
const planSchema = z.object({
  products: z.array(z.object({ name: z.string(), full: z.string(), what: z.string(), how: z.string(), note: z.string() })),
  morning: z.array(z.string()), evenings: z.array(z.array(z.string())).length(8),
});
type Plan = z.infer<typeof planSchema>;

// The cosmetics page numbers its eight-day evening cycle by days since the epoch.
const evening = (date: Temporal.PlainDate) => (Temporal.PlainDate.from('1970-01-01').until(date).days % 8 + 8) % 8;

let cached: { plan: Plan; until: number } | undefined;
/** The published care plan for the coming week, so that the language model answers questions about it from facts. */
export async function careContext(from: Temporal.PlainDate) {
  if (!cached || cached.until < Date.now()) {
    try {
      const response = await fetch(page + '/care.json', { signal: AbortSignal.timeout(4_000) });
      if (!response.ok) throw new Error('Care plan HTTP ' + response.status);
      cached = { plan: planSchema.parse(await response.json()), until: Date.now() + 5 * 60_000 };
    } catch { if (!cached) return undefined; }
  }
  const { products, morning, evenings } = cached.plan;
  return { products, everyMorning: morning, evenings: Object.fromEntries(Array.from({ length: 8 }, (_, index) => {
    const date = from.add({ days: index });
    return [date.toString(), evenings[evening(date)]];
  })) };
}

/** Mornings never change, so there is one picture for all of them. */
export function carePicture(date: Temporal.PlainDate, part: 'morning' | 'evening', now = Temporal.Now.instant()): Answer {
  const file = part === 'morning' ? 'morning' : `evening-${evening(date)}`;
  // Telegram caches pictures by URL, so every request gets its own one and shows the current shelf.
  return { text: '', photo: `${page}/${file}.png?at=${now.epochMilliseconds}` };
}

/** Answers «что мажем на лицо?». Like the page, it counts 4:00–16:00 as morning and the hours after midnight as the previous evening. */
export function careAnswer(draft: Pick<Draft, 'intent' | 'date' | 'reply'>, now = Temporal.Now.instant()): Answer | null {
  if (draft.intent !== 'care' && draft.intent !== 'care_morning' && draft.intent !== 'care_evening') return null;
  const moment = now.toZonedDateTimeISO(zone);
  const today = moment.toPlainDate();
  const date = draft.date ? Temporal.PlainDate.from(draft.date) : today;
  const isToday = date.equals(today);
  const part = draft.intent === 'care_morning' ? 'morning' : draft.intent === 'care_evening' ? 'evening'
    : isToday && moment.hour >= 4 && moment.hour < 16 ? 'morning' : 'evening';
  const night = isToday && part === 'evening' && moment.hour < 4;
  const label = isToday ? '' : `${date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' })}, ${part === 'morning' ? 'утро' : 'вечер'}`;
  return { ...carePicture(night ? date.subtract({ days: 1 }) : date, part, now), text: [label, draft.reply].filter(Boolean).join('\n') };
}
