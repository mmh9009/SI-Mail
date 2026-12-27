import { ChevronLeft, FileText, Inbox, Mail, ArrowUpDown } from 'lucide-react';
import type { Folder, MessageSummary, TriageResult } from '../../../shared/types.ts';
import { dayKey, at, addDays } from '../../../shared/calendar.ts';
import { between, useCalendar } from '../calendar.ts';
import { prefs, shortDate, t } from '../i18n.ts';
import { label } from '../mail.ts';
import { AllClear, dayPart, Sky } from './Art.tsx';
import { EventRow } from './Calendar.tsx';
import { Avatar, Btn } from './ui.tsx';

interface Props {
  name: string; folders: Folder[]; items: MessageSummary[]; triage: Map<string, TriageResult>; sorting: boolean; canSort: boolean;
  onPrioritize: () => void; onOpen: (m: MessageSummary) => void; onFolder: (id: string) => void; onUnread: () => void; onCalendar: () => void;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? t('صباح الخير', 'Good morning') : t('مساء الخير', h < 18 ? 'Good afternoon' : 'Good evening');
}

/** What the reading pane shows while no message is open. */
export function Home({ name, folders, items, triage, sorting, canSort, onPrioritize, onOpen, onFolder, onUnread, onCalendar }: Props) {
  const midnight = at(dayKey(Date.now()));
  const today = between(useCalendar(), +midnight, +addDays(midnight, 1)).slice(0, 4);
  const inbox = folders.find((f) => f.role === 'inbox'), drafts = folders.find((f) => f.role === 'drafts');
  const hot = items.filter((m) => ['urgent', 'action'].includes(triage.get(m.id)?.priority ?? ''));
  const urgent = hot.filter((m) => triage.get(m.id)!.priority === 'urgent').length;
  const next = (triage.size ? hot.sort((a, b) => Number(triage.get(b.id)!.priority === 'urgent') - Number(triage.get(a.id)!.priority === 'urgent')) : items.filter((m) => !m.seen)).slice(0, 4);
  const first = name.trim().split(/\s+/)[0];
  return (
    <div className="home">
      <section className="hero">
        <Sky part={dayPart()} />
        <h1>{greeting()}{first ? t(`، ${first}`, `, ${first}`) : ''}</h1>
        <p>{new Date().toLocaleDateString(prefs.lang === 'ar' ? 'ar-EG-u-ca-gregory-nu-latn' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
          {' · '}{triage.size ? (hot.length ? t(`${urgent} عاجل و${hot.length - urgent} في انتظار ردك`, `${urgent} urgent, ${hot.length - urgent} waiting for you`) : t('لا شيء عاجل الآن', 'Nothing urgent right now'))
            : inbox?.unread ? t(`عندك ${inbox.unread} غير مقروء`, `${inbox.unread} unread`) : t('الوارد كله مقروء', 'Your inbox is all read')}</p>
        {canSort && !triage.size && <Btn icon={ArrowUpDown} busy={sorting} disabled={!items.length} onClick={onPrioritize}>{t('ابدأ يومك بالأهم', 'Start with what matters')}</Btn>}
      </section>
      <section className="stats">
        {inbox && <button className="stat" onClick={onUnread}><Mail /><b>{inbox.unread}</b><span>{t('غير مقروء', 'Unread')}</span></button>}
        {inbox && <button className="stat b" onClick={() => onFolder(inbox.id)}><Inbox /><b>{inbox.total}</b><span>{t('في الوارد', 'In inbox')}</span></button>}
        {drafts && <button className="stat c" onClick={() => onFolder(drafts.id)}><FileText /><b>{drafts.total}</b><span>{t('مسودات', 'Drafts')}</span></button>}
      </section>
      {!!today.length && <section className="next-up"><h2>{t('مواعيد اليوم', 'Today’s events')}</h2>{today.map((o) => <EventRow key={`${o.event.id}-${o.start}`} o={o} onOpen={onCalendar} />)}</section>}
      {!!next.length && <section className="next-up">
        <h2>{triage.size ? t('الأهم الآن', 'Most important now') : t('لم تقرأها بعد', 'Not read yet')}</h2>
        {next.map((m) => <button key={m.id} onClick={() => onOpen(m)}><Avatar a={m.from} /><span className="grow"><b className="ellipsis" dir="auto">{m.subject || t('(بدون موضوع)', '(no subject)')}</b><small className="ellipsis" dir="auto">{triage.get(m.id)?.reason || label(m.from)}</small></span><time>{shortDate(m.date)}</time><ChevronLeft size={16} className="muted flip" /></button>)}
      </section>}
      {!next.length && !triage.size && inbox?.unread === 0 && <section className="clear"><AllClear /><b>{t('كل شيء تمام، لا رسائل تنتظرك', 'All clear, nothing is waiting')}</b><small>{t('خذ نَفَسًا، ثم ابدأ رسالة جديدة بالضغط على C', 'Take a breath, then press C to start a new message')}</small></section>}
      <section className="keys"><span><kbd>⌘/Ctrl K</kbd> {t('الأوامر السريعة', 'Quick commands')}</span><span><kbd>C</kbd> {t('كتابة', 'Compose')}</span><span><kbd>J</kbd> <kbd>K</kbd> {t('تنقّل', 'Navigate')}</span><span><kbd>R</kbd> {t('رد', 'Reply')}</span></section>
    </div>
  );
}
