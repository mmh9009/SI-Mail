/** The owner's appointments, kept on this computer only. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dueReminder, type Occurrence } from '../../shared/calendar.ts';
import type { CalendarEvent } from '../../shared/types.ts';
import { MailError } from './errors.ts';

const REPEATS = ['day', 'week', 'month', 'year'];

function check(e: CalendarEvent): CalendarEvent {
  const start = Date.parse(e.start), end = Date.parse(e.end), title = e.title.trim().slice(0, 200);
  if (!title) throw new MailError('invalid', 'Give the event a title');
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) throw new MailError('invalid', 'The event must end after it starts');
  return {
    id: e.id || randomUUID(), title, start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay: !!e.allDay,
    ...(e.repeat && REPEATS.includes(e.repeat) ? { repeat: e.repeat } : {}),
    place: e.place.trim().slice(0, 300), note: e.note.slice(0, 2000), remind: e.remind === null || !Number.isFinite(e.remind) ? null : Math.round(e.remind),
    ...(e.mail ? { mail: { ...e.mail, subject: e.mail.subject.slice(0, 300) } } : {}),
    // Saving again with another time earns a new reminder; an occurrence that is already over does not.
    saved: new Date().toISOString(),
  };
}

export class Calendar {
  private dir: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dir: string) { this.dir = dir; }

  /** Read from disk each time: every browser or profile runs its own engine over the same file. */
  async list(): Promise<CalendarEvent[]> {
    try { return JSON.parse(await readFile(join(this.dir, 'calendar.json'), 'utf8')) as CalendarEvent[]; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return [];
    }
  }

  /** `fn` returns the new list, or nothing when there is no change. */
  private change(fn: (list: CalendarEvent[]) => CalendarEvent[] | undefined): Promise<void> {
    const next = this.queue.then(async () => {
      const list = fn(await this.list());
      if (!list) return;
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = join(this.dir, 'calendar.json'), tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(list), { mode: 0o600 });
      await rename(tmp, file);
    });
    this.queue = next.catch(() => {});
    return next;
  }

  async save(event: CalendarEvent): Promise<CalendarEvent> {
    const e = check(event);
    await this.change((list) => {
      const old = list.find((x) => x.id === e.id);
      // Fixing a typo must not ring again for the same time.
      if (old?.reminded && old.start === e.start && old.remind === e.remind && old.repeat === e.repeat) e.reminded = old.reminded;
      return [...list.filter((x) => x.id !== e.id), e];
    });
    return e;
  }

  remove(id: string): Promise<void> { return this.change((list) => list.filter((x) => x.id !== id)); }

  /** Reminders to show now. Each is marked as shown in the same step. */
  async due(now = Date.now()): Promise<Occurrence[]> {
    const out: Occurrence[] = [];
    await this.change((list) => {
      const next = list.map((e) => {
        const o = dueReminder(e, now);
        if (!o) return e;
        out.push(o);
        return { ...e, reminded: new Date(o.start).toISOString() };
      });
      return out.length ? next : undefined;
    });
    return out;
  }
}
