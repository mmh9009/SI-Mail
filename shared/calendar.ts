/** Date arithmetic of the calendar, used by the engine for reminders and by the app for drawing. Local time throughout. */
import type { CalendarEvent } from './types.ts';

const MINUTE = 60_000, DAY = 86_400_000;
export interface Occurrence { event: CalendarEvent; start: number; end: number }

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date | number): string => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
export const timeKey = (d: Date | number): string => { const x = new Date(d); return `${pad(x.getHours())}:${pad(x.getMinutes())}`; };
/** Midnight, or the given time, of a YYYY-MM-DD day. */
export const at = (day: string, time = '00:00'): Date => new Date(`${day}T${time}:00`);
export const addDays = (d: Date | number, n: number): Date => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

/** The n-th repetition, or undefined when that month has no such day. Dates move, clock times stay. */
function nth(start: Date, repeat: CalendarEvent['repeat'], n: number): Date | undefined {
  const d = new Date(start);
  if (repeat === 'day') d.setDate(d.getDate() + n);
  else if (repeat === 'week') d.setDate(d.getDate() + 7 * n);
  else if (repeat === 'month') d.setMonth(d.getMonth() + n);
  else if (repeat === 'year') d.setFullYear(d.getFullYear() + n);
  return (repeat === 'month' || repeat === 'year') && d.getDate() !== start.getDate() ? undefined : d;
}

/** Every occurrence that touches [from, to), oldest first. */
export function occurrences(event: CalendarEvent, from: number, to: number): Occurrence[] {
  const start = new Date(event.start);
  if (Number.isNaN(+start)) return [];
  const length = event.allDay ? DAY - 1 : Math.max(0, Date.parse(event.end) - +start);
  const step = { day: 1, week: 7, month: 31, year: 366 }[event.repeat ?? 'day'] * DAY;
  const out: Occurrence[] = [];
  for (let n = event.repeat ? Math.max(0, Math.floor((from - length - +start) / step) - 1) : 0; ; n++) {
    const s = event.repeat ? nth(start, event.repeat, n) : start;
    if (s && +s >= to) break;
    if (s && +s + length >= from) out.push({ event, start: +s, end: +s + length });
    if (!event.repeat) break;
  }
  return out;
}

/** The latest occurrence whose reminder time has come and was not announced. Nothing older than a day is announced. */
export function dueReminder(e: CalendarEvent, now: number): Occurrence | undefined {
  if (e.remind === null) return undefined;
  const lead = e.remind * MINUTE;
  return occurrences(e, now - DAY, now + Math.max(lead, 0) + 1)
    .filter((o) => o.start - lead <= now && now - (o.start - lead) < Math.max(lead, 0) + DAY && o.end >= Date.parse(e.saved) && !(e.reminded && o.start <= Date.parse(e.reminded))).at(-1);
}
