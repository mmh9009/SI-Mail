/** Appointments and reminders: a month, the chosen day, what comes next, and the form behind them. */
import { Bell, CalendarPlus, Check, ChevronLeft, ChevronRight, Mail, MapPin, Repeat, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { addDays, at, dayKey, timeKey, type Occurrence } from '../../../shared/calendar.ts';
import type { CalendarEvent, EventDraft, MessageFull } from '../../../shared/types.ts';
import { between, useCalendar } from '../calendar.ts';
import { locale, prefs, t } from '../i18n.ts';
import { emailForAi } from '../mail.ts';
import { errorText, rpc } from '../rpc.ts';
import { Btn, Empty, Field, Spinner } from './ui.tsx';

const HOUR = 3_600_000;
/** Events shown inside one square of the month */
const IN_CELL = 3;

/** What the form opens with: an existing event, a day, or a message to look for dates in. */
export interface EditorStart { event?: CalendarEvent; day?: string; from?: { accountId: string; m: MessageFull } }

const clock = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
const dayName = (ms: number) => { const k = dayKey(ms); return k === dayKey(Date.now()) ? t('اليوم', 'Today') : k === dayKey(addDays(Date.now(), 1)) ? t('غدًا', 'Tomorrow') : new Date(ms).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }); };

export function EventRow({ o, onOpen, withDay }: { o: Occurrence; onOpen: () => void; withDay?: boolean }) {
  const e = o.event;
  return <button type="button" className="event-row" onClick={onOpen}>
    <time>{withDay && <b>{dayName(o.start)}</b>}{e.allDay ? t('طوال اليوم', 'All day') : <>{clock(o.start)}{o.end > o.start && <small>{clock(o.end)}</small>}</>}</time>
    <span className="grow"><b className="ellipsis" dir="auto">{e.title}</b>
      <small className="row">{e.place && <span className="ellipsis"><MapPin size={12} /> <bdi>{e.place}</bdi></span>}{e.repeat && <Repeat size={12} aria-label={t('متكرر', 'Repeats')} />}{e.remind !== null && <Bell size={12} aria-label={t('له تذكير', 'Has a reminder')} />}{e.mail && <Mail size={12} aria-label={t('من رسالة', 'From a message')} />}</small></span>
  </button>;
}

interface Props { onEdit: (s: EditorStart) => void; onClose: () => void; onToast: (s: string, e?: boolean) => void; onOpenMail: (accountId: string, folderId: string, id: string) => void }

export function Calendar({ onEdit, onClose, onToast, onOpenMail }: Props) {
  const events = useCalendar();
  const [day, setDay] = useState(() => dayKey(Date.now()));
  const [month, setMonth] = useState(() => dayKey(Date.now()).slice(0, 7));
  const first = at(`${month}-01`), today = dayKey(Date.now());
  // Six weeks from the Sunday on or before the 1st always hold the whole month.
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i - first.getDay()));
  const byDay = useMemo(() => new Map(days.map((d) => [dayKey(d), between(events, +d, +addDays(d, 1))])), [events, month]);
  const turn = (n: number) => { const d = new Date(first); d.setMonth(d.getMonth() + n); setMonth(dayKey(d).slice(0, 7)); };
  const pick = (d: string) => { setDay(d); setMonth(d.slice(0, 7)); };
  const chosen = between(events, +at(day), +addDays(at(day), 1));
  const tomorrow = +addDays(at(today), 1);
  const coming = between(events, tomorrow, +addDays(tomorrow, 14)).filter((o) => o.start >= tomorrow).sort((a, b) => a.start - b.start).slice(0, 8);
  const openMail = async (e: CalendarEvent) => {
    try { const x = await rpc('calendar.locate', { id: e.id }); onOpenMail(e.mail!.accountId, x.folderId, x.id); } catch (err) { onToast(errorText(err), true); }
  };
  const [Back, Next] = prefs.lang === 'ar' ? [ChevronRight, ChevronLeft] : [ChevronLeft, ChevronRight];
  return <section className="calendar" aria-label={t('التقويم', 'Calendar')}>
    <header className="row">
      <h2 aria-live="polite">{first.toLocaleDateString(locale(), { month: 'long', year: 'numeric' })}</h2>
      <Btn icon={Back} variant="ghost" title={t('الشهر السابق', 'Previous month')} onClick={() => turn(-1)} />
      <Btn icon={Next} variant="ghost" title={t('الشهر التالي', 'Next month')} onClick={() => turn(1)} />
      <Btn onClick={() => pick(today)}>{t('اليوم', 'Today')}</Btn><span className="grow" />
      <Btn icon={CalendarPlus} variant="primary" onClick={() => onEdit({ day })}>{t('موعد جديد', 'New event')}</Btn>
      <Btn icon={X} variant="ghost" title={t('رجوع للبريد', 'Back to mail')} onClick={onClose} />
    </header>
    <div className="cal-body">
      <div className="month">
        {days.slice(0, 7).map((d) => <span className="weekday" key={+d}>{d.toLocaleDateString(locale(), { weekday: 'long' })}</span>)}
        {days.map((d) => {
          const k = dayKey(d), list = byDay.get(k) ?? [];
          return <button type="button" key={k} data-day={k} className={`cell ${k.startsWith(month) ? '' : 'out'} ${k === today ? 'today' : ''}`} aria-pressed={k === day} aria-label={`${d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}${list.length ? t(`، مواعيد: ${list.length}`, `, ${list.length} events`) : ''}`}
            onClick={() => pick(k)} onDoubleClick={() => onEdit({ day: k })}>
            <b>{d.getDate()}</b>
            {list.slice(0, IN_CELL).map((o) => <span className={`bit ellipsis ${o.event.allDay ? 'all' : ''}`} key={`${o.event.id}-${o.start}`} dir="auto">{o.event.title}</span>)}
            {list.length > IN_CELL && <small>+{list.length - IN_CELL}</small>}
          </button>;
        })}
      </div>
      <aside className="scroll">
        <h3>{dayName(+at(day))}</h3>
        {chosen.map((o) => <div className="event-card" key={`${o.event.id}-${o.start}`}><EventRow o={o} onOpen={() => onEdit({ event: o.event })} />
          {o.event.note && <p className="muted small" dir="auto">{o.event.note}</p>}
          {o.event.mail && <Btn icon={Mail} variant="ghost" onClick={() => void openMail(o.event)}>{t('افتح الرسالة', 'Open the message')}</Btn>}</div>)}
        {!chosen.length && <Empty icon={CalendarPlus}>{t('لا مواعيد في هذا اليوم', 'Nothing on this day')}</Empty>}
        {!!coming.length && <><h3>{t('القادم', 'Coming up')}</h3>{coming.map((o) => <EventRow key={`${o.event.id}-${o.start}`} o={o} withDay onOpen={() => onEdit({ event: o.event })} />)}</>}
      </aside>
    </div>
  </section>;
}

interface Form { title: string; day: string; time: string; endTime: string; allDay: boolean; repeat: string; place: string; note: string; remind: string }
const TIMED = '15', ALL_DAY = '-540';

function blank(day = dayKey(Date.now())): Form {
  // The next full hour, unless that is already tomorrow.
  const h = Math.min(new Date().getHours() + 1, 22);
  return { title: '', day, time: timeKey(at(day).setHours(h)), endTime: timeKey(at(day).setHours(h + 1)), allDay: false, repeat: '', place: '', note: '', remind: TIMED };
}
const fromEvent = (e: CalendarEvent): Form => ({ title: e.title, day: dayKey(Date.parse(e.start)), time: timeKey(Date.parse(e.start)), endTime: timeKey(Date.parse(e.end)), allDay: !!e.allDay, repeat: e.repeat ?? '', place: e.place, note: e.note, remind: String(e.remind ?? '') });
const later = (day: string, time: string) => { const s = +at(day, time) + HOUR; return dayKey(s) === day ? timeKey(s) : '23:59'; };
const fromDraft = (d: EventDraft): Form => ({
  ...blank(d.day), title: d.title, place: d.place,
  ...(d.time ? { time: d.time, endTime: d.endTime && d.endTime > d.time ? d.endTime : later(d.day, d.time) } : { allDay: true, remind: ALL_DAY }),
});

export function EventEditor({ start, onClose, onToast }: { start: EditorStart; onClose: () => void; onToast: (s: string, e?: boolean) => void }) {
  const { event, from } = start;
  const box = useRef<HTMLDialogElement>(null);
  const [f, setF] = useState<Form>(() => (event ? fromEvent(event) : { ...blank(start.day), title: from?.m.subject ?? '' }));
  const [drafts, setDrafts] = useState<EventDraft[]>([]);
  const [looking, setLooking] = useState(!!from);
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  useEffect(() => { box.current?.showModal(); }, []);
  useEffect(() => {
    if (!from) return;
    let live = true;
    rpc('calendar.find', { email: emailForAi(from.m) }).then((list) => {
      if (!live) return;
      setDrafts(list);
      if (list[0]) setF(fromDraft(list[0])); else setHint(t('لم أجد موعدًا محددًا في الرسالة. اكتبه بنفسك.', 'No clear date was found in the message. Fill it in yourself.'));
    }, (e) => { if (live) setHint(`${errorText(e)}. ${t('تقدر تكتب الموعد بنفسك.', 'You can fill it in yourself.')}`); }).finally(() => { if (live) setLooking(false); });
    return () => { live = false; };
  }, []);
  const save = async () => {
    if (!f.allDay && f.endTime < f.time) return setError(t('وقت النهاية قبل البداية', 'It ends before it starts'));
    setBusy(true); setError('');
    const begin = f.allDay ? at(f.day) : at(f.day, f.time);
    try {
      await rpc('calendar.save', { event: {
        id: event?.id ?? '', title: f.title, start: begin.toISOString(), end: (f.allDay ? begin : at(f.day, f.endTime)).toISOString(), allDay: f.allDay, repeat: (f.repeat || undefined) as CalendarEvent['repeat'],
        place: f.place, note: f.note, remind: f.remind === '' ? null : Number(f.remind), mail: from ? { accountId: from.accountId, folderId: from.m.folderId, id: from.m.id, messageId: from.m.messageId, subject: from.m.subject } : event?.mail, saved: '',
      } });
      onToast(t('حُفظ الموعد', 'Event saved'));
      onClose();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const remove = async () => {
    if (!confirm(event!.repeat ? t('حذف الموعد بكل تكراراته؟', 'Delete the event and all its repetitions?') : t('حذف هذا الموعد؟', 'Delete this event?'))) return;
    try { await rpc('calendar.remove', { id: event!.id }); onToast(t('حُذف الموعد', 'Event deleted')); onClose(); } catch (e) { setError(errorText(e)); }
  };
  const reminders: [string, string][] = f.allDay
    ? [[ALL_DAY, t('9 صباحًا في نفس اليوم', '9 am on the day')], ['900', t('9 صباحًا قبلها بيوم', '9 am the day before')], ['9540', t('9 صباحًا قبلها بأسبوع', '9 am a week before')]]
    : [['0', t('وقت الموعد', 'When it starts')], ['5', t('قبلها بـ 5 دقائق', '5 minutes before')], [TIMED, t('قبلها بربع ساعة', '15 minutes before')], ['30', t('قبلها بنصف ساعة', '30 minutes before')], ['60', t('قبلها بساعة', '1 hour before')], ['1440', t('قبلها بيوم', '1 day before')], ['10080', t('قبلها بأسبوع', '1 week before')]];
  return <dialog ref={box} className="event-editor" aria-label={event ? t('تعديل الموعد', 'Edit event') : t('موعد جديد', 'New event')} onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="row"><h2 className="grow">{event ? t('تعديل الموعد', 'Edit event') : t('موعد جديد', 'New event')}</h2><Btn icon={X} variant="ghost" title={t('إغلاق', 'Close')} onClick={onClose} /></div>
      {looking && <div className="note" role="status"><Spinner />{t('أبحث عن المواعيد في الرسالة…', 'Looking for dates in the message…')}</div>}
      {hint && <div className="note" role="status">{hint}</div>}
      {drafts.length > 1 && <div className="row wrap"><Sparkles size={15} />{drafts.map((d, i) => <Btn key={i} onClick={() => setF(fromDraft(d))}><bdi>{d.title}</bdi></Btn>)}</div>}
      <Field label={t('العنوان', 'Title')}><input required autoFocus dir="auto" maxLength={200} value={f.title} onChange={(e) => set({ title: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={f.allDay} onChange={(e) => set({ allDay: e.target.checked, remind: f.remind === '' ? '' : e.target.checked ? ALL_DAY : TIMED })} /> {t('طوال اليوم', 'All day')}</label>
      <div className="when"><Field label={t('اليوم', 'Day')}><input type="date" required value={f.day} onChange={(e) => set({ day: e.target.value })} /></Field>
        {!f.allDay && <><Field label={t('من', 'From')}><input type="time" required value={f.time} onChange={(e) => set({ time: e.target.value, ...(e.target.value ? { endTime: later(f.day, e.target.value) } : {}) })} /></Field>
          <Field label={t('إلى', 'To')}><input type="time" required value={f.endTime} onChange={(e) => set({ endTime: e.target.value })} /></Field></>}</div>
      <div className="grid">
        <Field label={t('التذكير', 'Reminder')}><select value={f.remind} onChange={(e) => set({ remind: e.target.value })}><option value="">{t('بدون تذكير', 'None')}</option>{reminders.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
        <Field label={t('التكرار', 'Repeat')}><select value={f.repeat} onChange={(e) => set({ repeat: e.target.value })}><option value="">{t('مرة واحدة', 'Once')}</option><option value="day">{t('كل يوم', 'Every day')}</option><option value="week">{t('كل أسبوع', 'Every week')}</option><option value="month">{t('كل شهر', 'Every month')}</option><option value="year">{t('كل سنة', 'Every year')}</option></select></Field>
      </div>
      <Field label={t('المكان أو الرابط', 'Place or link')}><input dir="auto" maxLength={300} value={f.place} onChange={(e) => set({ place: e.target.value })} /></Field>
      <Field label={t('ملاحظة', 'Note')}><textarea dir="auto" rows={2} maxLength={2000} value={f.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row"><Btn type="submit" variant="primary" icon={Check} busy={busy} disabled={looking}>{t('حفظ', 'Save')}</Btn><span className="grow" />{event && <Btn icon={Trash2} variant="danger" onClick={() => void remove()}>{t('حذف', 'Delete')}</Btn>}</div>
    </form>
  </dialog>;
}
