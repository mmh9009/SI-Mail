/** Appointments: repetition, reminders, storage, and dates found by the writing model. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { at, dayKey, dueReminder, occurrences } from '../../shared/calendar.ts';
import type { CalendarEvent } from '../../shared/types.ts';
import { parseEvents } from '../src/ai/prompts.ts';
import { Calendar } from '../src/calendar.ts';

let dir: string;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'simail-cal-')); });
after(() => rm(dir, { recursive: true }));

const MIN = 60_000, HOUR = 60 * MIN;
const make = (p: Partial<CalendarEvent> & { start: string }): CalendarEvent => ({ id: '', title: 'Visit', end: p.start, place: '', note: '', remind: 15, saved: new Date(0).toISOString(), ...p });
const days = (e: CalendarEvent, from: string, to: string) => occurrences(e, +at(from), +at(to)).map((o) => dayKey(o.start));

test('repetition keeps the clock time and skips months without the day', () => {
  const e = (day: string, repeat?: CalendarEvent['repeat']) => make({ start: at(day, '10:00').toISOString(), end: at(day, '11:00').toISOString(), repeat });
  assert.deepEqual(days(e('2026-01-31', 'month'), '2026-01-01', '2026-06-01'), ['2026-01-31', '2026-03-31', '2026-05-31']);
  assert.deepEqual(days(e('2024-02-29', 'year'), '2025-01-01', '2029-01-01'), ['2028-02-29']);
  assert.deepEqual(days(e('2020-01-05', 'week'), '2026-12-01', '2026-12-15'), ['2026-12-06', '2026-12-13']);
  assert.equal(days(e('2020-01-05', 'day'), '2026-12-01', '2026-12-04').length, 3);
  assert.deepEqual(days(e('2026-12-10'), '2026-12-01', '2026-12-10'), []);
  assert.equal(new Date(occurrences(e('2020-01-05', 'day'), +at('2026-07-01'), +at('2026-07-02'))[0]!.start).getHours(), 10);
  assert.deepEqual(occurrences(make({ start: 'broken', repeat: 'day' }), 0, 1e12), []);
});

test('a reminder comes once, on time, also after the computer slept, but not days late', () => {
  const start = +at('2026-12-10', '10:00');
  const e = make({ start: new Date(start).toISOString(), end: new Date(start + HOUR).toISOString() });
  assert.equal(dueReminder(e, start - 16 * MIN), undefined);
  assert.equal(dueReminder(e, start - 15 * MIN)?.start, start);
  assert.equal(dueReminder(e, start + 5 * HOUR)?.start, start, 'woke up later');
  assert.equal(dueReminder(e, start + 30 * HOUR), undefined);
  assert.equal(dueReminder({ ...e, reminded: e.start }, start), undefined);
  assert.equal(dueReminder({ ...e, remind: null }, start), undefined);
  assert.equal(dueReminder({ ...e, saved: new Date(start + 2 * HOUR).toISOString() }, start + 2 * HOUR), undefined, 'noted down after it was over');
  const week = { ...e, remind: 10_080 };
  assert.equal(dueReminder(week, start - 3 * 24 * HOUR)?.start, start, 'the computer was off when a week-ahead reminder was due');
  const daily = { ...e, repeat: 'day' as const, reminded: e.start };
  assert.equal(dueReminder(daily, start + HOUR), undefined);
  assert.equal(dayKey(dueReminder(daily, +at('2026-12-11', '09:50'))!.start), '2026-12-11');
  const all = make({ start: at('2026-12-10').toISOString(), allDay: true, remind: -540 });
  assert.equal(dueReminder(all, +at('2026-12-10', '08:59')), undefined);
  assert.ok(dueReminder(all, +at('2026-12-10', '09:00')));
});

test('events are kept, validated and announced once', async () => {
  const cal = new Calendar(dir), other = new Calendar(dir);
  const start = Date.now() + 10 * MIN;
  const e = await cal.save(make({ title: ' Audit ', start: new Date(start).toISOString(), end: new Date(start + HOUR).toISOString() }));
  assert.equal(e.title, 'Audit');
  assert.equal((await other.list()).length, 1);
  assert.equal((await cal.due()).length, 1);
  assert.equal((await other.due()).length, 0);
  await cal.save({ ...e, title: 'Audit meeting' });
  assert.equal((await cal.due()).length, 0, 'a new title does not ring again');
  await cal.save({ ...e, start: new Date(start + MIN).toISOString() });
  assert.equal((await cal.due()).length, 1, 'a new time does');
  await assert.rejects(cal.save({ ...e, title: ' ' }));
  await assert.rejects(cal.save({ ...e, end: new Date(0).toISOString() }));
  await cal.remove(e.id);
  assert.deepEqual(await cal.list(), []);
});

test('only well formed dates are taken from the model', () => {
  assert.deepEqual(parseEvents('Sure:\n[{"title":"Demo","day":"2026-12-30","time":"14:00","endTime":"25:00","place":"Room 2"},{"title":"x","day":"2026-02-31"},{"title":"","day":"2026-12-30"},null]'),
    [{ title: 'Demo', day: '2026-12-30', time: '14:00', endTime: undefined, place: 'Room 2' }]);
  assert.deepEqual(parseEvents('[]'), []);
  assert.equal(parseEvents('no dates'), undefined);
});
