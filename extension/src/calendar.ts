/** The app's copy of the calendar, reloaded whenever the engine says it changed. */
import { useSyncExternalStore } from 'react';
import { occurrences, type Occurrence } from '../../shared/calendar.ts';
import type { CalendarEvent } from '../../shared/types.ts';
import { on, rpc } from './rpc.ts';

let events: CalendarEvent[] = [];
const listeners = new Set<() => void>();

export const useCalendar = (): CalendarEvent[] => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => events);
export const loadCalendar = async (): Promise<void> => { events = await rpc('calendar.list'); listeners.forEach((f) => f()); };
on('calendar.changed', () => void loadCalendar().catch(() => {}));

export const between = (list: CalendarEvent[], from: number, to: number): Occurrence[] =>
  list.flatMap((e) => occurrences(e, from, to)).sort((a, b) => Number(!!b.event.allDay) - Number(!!a.event.allDay) || a.start - b.start);
