import { Temporal } from '@js-temporal/polyfill';
import type { Nap } from '../../packages/domain/health.js';

export type Night = {
  day: string; asleep: number; core: number; deep: number; rem: number; awake: number; startedAt: string; endedAt: string;
  naps?: Nap[];
};
type Phase = 'core' | 'deep' | 'rem' | 'awake' | 'asleep' | 'bed';
type Piece = { phase: Phase; start: Temporal.PlainDateTime; end: Temporal.PlainDateTime };

// Shortcuts names the phases in the language of the phone. "Awake" goes before the general "asleep".
const names: [RegExp, Phase][] = [
  [/in ?bed|кроват|постел/i, 'bed'], [/awake|бодр|без сна|не сп/i, 'awake'], [/rem|быстр|бдг/i, 'rem'],
  [/deep|глубок/i, 'deep'], [/core|light|базов|основн|лёгк|легк/i, 'core'], [/asleep|sleep|сон|спит|спал|сна/i, 'asleep'],
];
export const sleepPhase = (label: string) => names.find(([pattern]) => pattern.test(label))?.[1];

const seconds = (from: Temporal.PlainDateTime, to: Temporal.PlainDateTime) => from.until(to, { largestUnit: 'second' }).seconds;

// The offset is dropped on purpose: a night is shown by the clock of the place where it was slept.
function wallClock(text = '') {
  const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?/.exec(text)?.[0];
  try { return time ? Temporal.PlainDateTime.from(time) : undefined; } catch { return; }
}

/** Joins the pieces of sleep from Apple Health into days: the longest sleep is the night, the others are naps. */
export function sleepNights(labels: string[], starts: string[], ends: string[]): Night[] | undefined {
  if (labels.length !== starts.length || labels.length !== ends.length) return;
  const pieces: Piece[] = [];
  for (const [index, label] of labels.entries()) {
    const phase = sleepPhase(label);
    const start = wallClock(starts[index]);
    const end = wallClock(ends[index]);
    if (!phase || !start || !end || seconds(start, end) < 0) return;
    if (phase !== 'bed') pieces.push({ phase, start, end });
  }
  pieces.sort((a, b) => Temporal.PlainDateTime.compare(a.start, b.start));

  const sessions: Piece[][] = [];
  let last: Temporal.PlainDateTime | undefined;
  for (const piece of pieces) {
    // Two devices can describe the same minutes, they are counted once.
    const start = last && Temporal.PlainDateTime.compare(piece.start, last) < 0 ? last : piece.start;
    if (Temporal.PlainDateTime.compare(start, piece.end) >= 0) continue;
    if (!last || seconds(last, start) > 3 * 3600) sessions.push([]);
    sessions.at(-1)!.push({ ...piece, start });
    last = piece.end;
  }

  const days = new Map<string, Night[]>();
  for (const session of sessions) {
    const first = session.findIndex(piece => piece.phase !== 'awake');
    if (first < 0) continue;
    const night = session.slice(first, session.findLastIndex(piece => piece.phase !== 'awake') + 1);
    const total = (...phases: Phase[]) => Math.round(night.filter(piece => phases.includes(piece.phase))
      .reduce((sum, piece) => sum + seconds(piece.start, piece.end), 0) / 60);
    const end = night.at(-1)!.end;
    const day = end.toPlainDate().toString();
    const asleep = total('core', 'deep', 'rem', 'asleep');
    if (!asleep || asleep > 1440) continue;
    days.set(day, [...days.get(day) ?? [], { day, asleep, core: total('core'), deep: total('deep'), rem: total('rem'), awake: total('awake'),
      startedAt: night[0].start.toString(), endedAt: end.toString() }]);
  }
  const nights = [...days.values()].map((sleeps): Night => {
    const night = sleeps.reduce((longest, sleep) => sleep.asleep > longest.asleep ? sleep : longest);
    const naps = sleeps.filter(sleep => sleep !== night)
      .map(({ asleep, startedAt, endedAt }) => ({ asleep, start: startedAt.slice(11, 16), end: endedAt.slice(11, 16) }));
    return { ...night, asleep: naps.reduce((sum, nap) => sum + nap.asleep, night.asleep), naps };
  }).filter(night => night.asleep <= 1440);
  // The period counts from the current minute, so the oldest night can be cut and is left out.
  const known = nights.sort((a, b) => a.day.localeCompare(b.day));
  return known.slice(known.length > 1 ? 1 : 0);
}
