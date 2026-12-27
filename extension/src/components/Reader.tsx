import {
  Archive, CalendarPlus, Flag, FolderInput, Forward, ListChecks, Languages, MailOpen, MessageCircleQuestion, Pin, PinOff, Printer,
  Reply, ReplyAll, ShieldAlert, PenLine, Square, TextQuote, Trash2, X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AiLang, AiTask, DecideView, Folder, MessageFull, Tone } from '../../../shared/types.ts';
import { longDate, prefs, t } from '../i18n.ts';
import { recordFor, useRecords } from '../records.ts';
import { emailForAi, fmt, hasCid, label, type ComposeMode } from '../mail.ts';
import { AiText, CopyBtn, ToneLang, useAi } from './ai.tsx';
import { DecisionCard } from './Decide.tsx';
import { Body, Files } from './Message.tsx';
import { ReplyStatus } from './ReplyStatus.tsx';
import { TagBar } from './TagBar.tsx';
import { ThreadItem, useThread } from './Thread.tsx';
import { Avatar, Btn, Menu } from './ui.tsx';

export interface AiReply { notes: string; tone: Tone; lang: AiLang }
interface Props {
  accountId: string; message: MessageFull; folders: Folder[];
  /** The owner's address, to tell their replies from others' */
  me: string;
  onCompose: (mode: ComposeMode, m: MessageFull, ai?: AiReply) => void;
  onMailto: (address: string) => void;
  onFlag: () => void; onUnread: () => void; onDelete: () => void; onMove: (targetId: string) => void; onClose: () => void;
  pinned: boolean; pinning: boolean; onPin: () => void;
  onError: (s: string) => void;
  decide: DecideView | null;
  onEvent: (m: MessageFull) => void;
}

export function Reader(p: Props) {
  const { message: m, folders } = p;
  const role = folders.find((f) => f.id === m.folderId)?.role;
  const target = (r: string) => folders.find((f) => f.role === r && f.id !== m.folderId);
  const archive = target('archive'), junk = target('junk'), inbox = target('inbox');
  const [tasks, setTasks] = useState(0);
  const deciding = p.decide && p.decide.active !== 'off' && role !== 'sent' && role !== 'drafts' ? p.decide : null;
  const frame = useRef<HTMLIFrameElement>(null);
  const thread = useThread(p.accountId, m);
  const sentId = folders.find((f) => f.role === 'sent')?.id;
  const turn = (s: (typeof thread.items)[number]) => <ThreadItem key={`${s.folderId}/${s.id}`} accountId={p.accountId} summary={s} mine={s.folderId === sentId || s.from.address.toLowerCase() === p.me.toLowerCase()} onCompose={p.onCompose} onMailto={p.onMailto} onError={p.onError} />;
  useRecords();
  const classified = !!recordFor(p.accountId, m)?.decision;
  const files = m.attachments.filter((a) => !(a.inline && a.contentId && hasCid(m.html ?? '', a.contentId)));
  return (
    <article className="reader">
      <header className="toolbar" aria-label={t('إجراءات الرسالة', 'Message actions')}>
        <Btn icon={X} variant="ghost" title={t('إغلاق الرسالة', 'Close message')} onClick={p.onClose} />
        <Btn icon={Reply} onClick={() => p.onCompose('reply', m)}>{t('رد', 'Reply')}</Btn>
        <Btn icon={ReplyAll} onClick={() => p.onCompose('replyAll', m)}>{t('رد على الكل', 'Reply all')}</Btn>
        <Btn icon={Forward} onClick={() => p.onCompose('forward', m)}>{t('إعادة توجيه', 'Forward')}</Btn>
        <span className="toolbar-divider" aria-hidden />
        <Btn icon={p.pinned ? PinOff : Pin} className="reader-pin" aria-pressed={p.pinned} disabled={p.pinning} onClick={p.onPin}>{p.pinned ? t('إلغاء التثبيت', 'Unpin') : t('تثبيت', 'Pin')}</Btn>
        <Btn icon={CalendarPlus} variant="ghost" title={t('أضف موعدًا من هذه الرسالة', 'Add an event from this message')} onClick={() => p.onEvent(m)} />
        {archive && <Btn icon={Archive} variant="ghost" onClick={() => p.onMove(archive.id)}>{t('أرشفة', 'Archive')}</Btn>}
        <Menu icon={FolderInput} title={t('نقل إلى', 'Move to')} labeled items={folders.filter((f) => f.id !== m.folderId).map((f) => ({ label: folderName(f), depth: f.depth, onPick: () => p.onMove(f.id) }))} />
        <Btn icon={Flag} variant="ghost" className={m.flagged ? 'flag-on' : ''} title={m.flagged ? t('إزالة العلم', 'Remove flag') : t('تمييز للمتابعة', 'Flag for follow-up')} aria-pressed={m.flagged} onClick={p.onFlag} />
        <Btn icon={MailOpen} variant="ghost" title={t('تعليم كغير مقروء', 'Mark unread')} onClick={p.onUnread} />
        {role === 'junk' && inbox ? <Btn icon={ShieldAlert} variant="ghost" title={t('ليست مزعجة', 'Not junk')} onClick={() => p.onMove(inbox.id)} />
          : junk && <Btn icon={ShieldAlert} variant="ghost" title={t('بريد مزعج', 'Junk')} onClick={() => p.onMove(junk.id)} />}
        <Btn icon={Printer} variant="ghost" title={t('طباعة', 'Print')} onClick={() => frame.current?.contentWindow?.print()} />
        <Btn icon={Trash2} variant="ghost" title={t('حذف', 'Delete')} onClick={p.onDelete} />
      </header>
      <div className="scroll">
        <h1 dir="auto">{m.subject || t('(بدون موضوع)', '(no subject)')}</h1>
        {role !== 'drafts' && <TagBar key={`t-${m.id}`} accountId={p.accountId} m={m} onError={p.onError} />}
        {(deciding || classified) && <DecisionCard key={`d-${m.id}`} accountId={p.accountId} m={m} auto={!!deciding?.auto} onEvent={() => p.onEvent(m)} onTasks={() => setTasks((n) => n + 1)}
          onReply={(notes) => p.onCompose('reply', m, { notes, tone: 'neutral', lang: 'auto' })} onArchive={archive && (() => p.onMove(archive.id))} onJunk={junk && (() => p.onMove(junk.id))} />}
        <AiCard key={`ai-${m.id}`} m={m} tasks={tasks} />
        {!thread.loading && role !== 'drafts' && <ReplyStatus key={`rs-${m.id}`} accountId={p.accountId} me={p.me} sentId={sentId} message={m} thread={thread.items} />}
        {(thread.loading || !!thread.items.length) && <h3 className="thread-title" role="status">{thread.loading ? t('أبحث عن بقية المحادثة…', 'Looking for the rest of the conversation…') : t(`المحادثة: ${thread.items.length + 1} رسائل`, `Conversation: ${thread.items.length + 1} messages`)}</h3>}
        {thread.items.filter((s) => s.date <= m.date).map(turn)}
        <div className="paper">
        <div className="sender">
          <Avatar a={m.from} />
          <div className="grow">
            <div><b dir="auto">{label(m.from)}</b> {m.from.name && <small dir="ltr">{m.from.address}</small>}</div>
            <details><summary>{t('إلى', 'To')}: <bdi>{m.to.map(label).join('، ') || '—'}</bdi></summary>
              <div className="who" dir="auto">
                <div>{t('إلى', 'To')}: {m.to.map(fmt).join(', ')}</div>
                {!!m.cc.length && <div>{t('نسخة', 'Cc')}: {m.cc.map(fmt).join(', ')}</div>}
                {!!m.bcc.length && <div>{t('نسخة مخفية', 'Bcc')}: {m.bcc.map(fmt).join(', ')}</div>}
              </div></details>
          </div>
          <time>{longDate(m.date)}</time>
        </div>
        <Body accountId={p.accountId} message={m} onMailto={p.onMailto} onError={p.onError} frameRef={frame} />
        {!!files.length && <Files accountId={p.accountId} message={m} files={files} onError={p.onError} />}
        </div>
        {thread.items.filter((s) => s.date > m.date).map(turn)}
        <QuickReply key={`qr-${m.id}`} onGo={(ai) => p.onCompose('reply', m, ai)} />
      </div>
    </article>
  );
}

export const folderName = (f: Folder): string => {
  const names = { inbox: t('الوارد', 'Inbox'), sent: t('المرسل', 'Sent'), drafts: t('المسودات', 'Drafts'), trash: t('المحذوفات', 'Trash'), junk: t('المزعج', 'Junk'), archive: t('الأرشيف', 'Archive') };
  return f.role ? names[f.role] : f.name;
};

function QuickReply({ onGo }: { onGo: (ai: AiReply) => void }) {
  const [notes, setNotes] = useState('');
  const [tone, setTone] = useState<Tone>('neutral');
  const [lang, setLang] = useState<AiLang>('auto');
  const ideas = [t('موافق، نبدأ', 'Agreed, let’s start'), t('وصلت، شكرًا', 'Received, thank you'), t('محتاج وقت للمراجعة', 'I need time to review'), t('نعتذر، غير ممكن حاليًا', 'Sorry, not possible now')];
  const go = () => onGo({ notes: notes.trim(), tone, lang });
  return (
    <section className="ai-card quick">
      <label htmlFor="quick-notes"><span className="spark"><PenLine size={18} /></span> {t('عايز ترد بإيه؟ اكتب بأي لهجة والذكاء الاصطناعي يصيغها', 'What do you want to say? Write it roughly and AI will draft it')}</label>
      <textarea id="quick-notes" dir="auto" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); }}
        placeholder={t('مثال: قوله موافقين بس نأجل الاجتماع للأسبوع الجاي', 'e.g. agree, but move the meeting to next week')} />
      <div className="ideas">{ideas.map((x) => <button key={x} type="button" onClick={() => setNotes((n) => (n.trim() ? `${n.trim()}، ${x}` : x))}>{x}</button>)}</div>
      <div className="row"><ToneLang tone={tone} lang={lang} onTone={setTone} onLang={setLang} /><span className="grow" /><Btn variant="ai-go" icon={PenLine} onClick={go}>{t('جهّز الرد', 'Draft reply')}</Btn></div>
    </section>
  );
}

function AiCard({ m, tasks }: { m: MessageFull; /** Increases each time tasks are requested from outside */ tasks: number }) {
  const ai = useAi();
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [asking, setAsking] = useState(false);
  const [q, setQ] = useState('');
  const [history, setHistory] = useState<{ q: string; a: string }[]>([]);
  const go = async (name: string, task: AiTask) => { setTitle(name); setText(''); return ai.run(task, setText); };
  const email = () => emailForAi(m);
  const lang: AiLang = prefs.lang;
  const listTasks = () => void go(t('المهام المطلوبة', 'Action items'), { kind: 'actions', email: email(), lang });
  useEffect(() => { if (tasks) listTasks(); }, [tasks]);
  const ask = async () => {
    const question = q.trim();
    if (!question) return;
    setQ('');
    const a = await go(question, { kind: 'ask', email: email(), question, history });
    if (a) setHistory((h) => [...h, { q: question, a }]);
  };
  return (
    <section className={`ai-card ${ai.busy ? 'busy' : ''}`}>
      <div className="row">
        <span className="spark"><PenLine size={18} /></span>
        <Btn variant="ai" icon={TextQuote} onClick={() => void go(t('الملخص', 'Summary'), { kind: 'summarize', email: email(), lang })}>{t('لخّص', 'Summarize')}</Btn>
        <Btn variant="ai" icon={Languages} onClick={() => void go(t('الترجمة', 'Translation'), { kind: 'translate', email: email(), lang: 'auto' })}>{t('ترجم', 'Translate')}</Btn>
        <Btn variant="ai" icon={ListChecks} onClick={listTasks}>{t('المهام', 'Tasks')}</Btn>
        <Btn variant="ai" icon={MessageCircleQuestion} aria-expanded={asking} onClick={() => setAsking(!asking)}>{t('اسأل', 'Ask')}</Btn>
        <span className="grow" />
        {ai.busy && <Btn icon={Square} variant="ghost" onClick={ai.cancel}>{t('إيقاف', 'Stop')}</Btn>}
        {!ai.busy && text && <Btn icon={X} variant="ghost" title={t('إغلاق', 'Close')} onClick={() => setText('')} />}
      </div>
      {asking && <form className="row" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <input className="grow" dir="auto" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('اسأل أي سؤال عن هذه الرسالة…', 'Ask anything about this message…')} />
        <Btn type="submit" variant="ai-go" disabled={!q.trim() || ai.busy}>{t('اسأل', 'Ask')}</Btn>
      </form>}
      {ai.error && <p className="error">{ai.error}</p>}
      {(text || ai.busy) && <div className="ai-out" aria-live="polite"><header><b className="grow" dir="auto">{title}</b>{text && !ai.busy && <CopyBtn text={text} />}</header>{text ? <AiText text={text} /> : <div className="lines"><i style={{ width: '92%' }} /><i style={{ width: '78%' }} /><i style={{ width: '55%' }} /></div>}</div>}
    </section>
  );
}
