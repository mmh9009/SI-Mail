/** Everything remembered about an account's mail: filter it, search it, classify more of it. */
import { Inbox, Search, Sparkles, Square, X, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { parseQuery, recordKey, score } from '../../../shared/search.ts';
import type { AccountConfig, Folder, MailRecord, SmartQuery, TicketStatus, Topic, TriagePriority } from '../../../shared/types.ts';
import { labelStyle, priorityNames, topicNames } from '../decisions.ts';
import { shortDate, t } from '../i18n.ts';
import { label } from '../mail.ts';
import { autoClassify, loadRecords, recordsOf, setAutoClassify, statusNames, takeRecords, useRecords } from '../records.ts';
import { errorText, rpc } from '../rpc.ts';
import { Avatar, Btn, Empty } from './ui.tsx';

/** How many messages one press of the classify button looks at, at most */
const BATCH = 100;
type Facet = 'reply' | 'status' | 'priority' | 'topic' | 'tag' | 'who';
type Picked = Partial<Record<Facet, string>>;
const SHOWN = 100;

const valuesOf = (r: MailRecord): Record<Facet, string[]> => ({
  reply: r.answered ? ['done'] : r.decision?.needsReply ? ['waiting'] : [],
  status: r.status ? [r.status] : [], priority: [r.priority ?? r.decision?.priority ?? ''], topic: [r.decision?.topic ?? ''],
  tag: [...new Set([...r.tags, ...(r.decision?.labels ?? [])])], who: [r.who],
});
const marked = (r: MailRecord) => !!(r.decision || r.status || r.priority || r.tags.length || r.who || r.note);

/** Kept while the app is open, so coming back from a message finds the same view. */
let kept: { account: string; text: string; picked: Picked; asked: SmartQuery | null } = { account: '', text: '', picked: {}, asked: null };

interface Props { account: AccountConfig; folders: Folder[]; onOpen: (folderId: string, id: string) => void; onClose: () => void; onToast: (s: string, e?: boolean) => void; onAiSettings: () => void }

export function Organizer({ account, folders, onOpen, onClose, onToast, onAiSettings }: Props) {
  const accountId = account.id;
  if (kept.account !== accountId) kept = { account: accountId, text: '', picked: {}, asked: null };
  const version = useRecords();
  const [text, setText] = useState(kept.text);
  const [picked, setPicked] = useState<Picked>(kept.picked);
  /** Filters the model made out of a sentence; typing again replaces them */
  const [asked, setAsked] = useState(kept.asked);
  const [busy, setBusy] = useState<'' | 'ask' | 'server' | 'classify'>('');
  const [progress, setProgress] = useState({ classified: 0, checked: 0 });
  const stop = useRef(false);
  kept = { account: accountId, text, picked, asked };
  useEffect(() => { void loadRecords(accountId).catch((e) => onToast(errorText(e), true)); return () => { stop.current = true; }; }, [accountId]);

  const fail = (e: unknown) => { onToast(errorText(e), true); if ((e as { code?: string }).code === 'ai_key') onAiSettings(); };
  const all = useMemo(() => recordsOf(accountId), [accountId, version]);
  const query = asked ?? parseQuery(text);
  const searching = !!(asked || text.trim() || Object.keys(picked).length);
  const shown = useMemo(() => all
    // With nothing asked for, show what has been organised; a search looks through everything seen.
    .filter((r) => (searching || marked(r)) && (Object.entries(picked) as [Facet, string][]).every(([f, v]) => valuesOf(r)[f].includes(v)))
    .map((r) => ({ r, s: score(r, query) })).filter((x) => x.s > 0)
    .sort((a, b) => (query.groups.length ? b.s - a.s : 0) || b.r.date.localeCompare(a.r.date))
    .map((x) => x.r), [all, picked, text, asked]);

  const facets: [Facet, string, Record<string, string>][] = [
    ['reply', t('الرد', 'Replies'), { waiting: t('تنتظر ردّي', 'Waiting for me'), done: t('رددت عليها', 'Answered') }],
    ['status', t('الحالة', 'Status'), statusNames()],
    ['priority', t('الأهمية', 'Importance'), priorityNames()],
    ['topic', t('الموضوع', 'Topic'), topicNames()],
    ['tag', t('العلامات', 'Tags'), {}],
    ['who', t('أتابعها مع', 'Following up with'), {}],
  ];
  const counts = (f: Facet) => {
    const n = new Map<string, number>();
    for (const r of all) for (const v of valuesOf(r)[f]) if (v) n.set(v, (n.get(v) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  };
  const toggle = (f: Facet, v: string) => setPicked((p) => { const n = { ...p }; if (n[f] === v) delete n[f]; else n[f] = v; return n; });

  const server = async (q: SmartQuery) => {
    if (!q.groups.length && !q.from) return;
    setBusy('server');
    try {
      const page = await rpc('mail.searchAll', { accountId, query: q });
      takeRecords(page.records);
    } catch (e) { fail(e); }
    setBusy('');
  };
  const ask = async () => {
    if (!text.trim()) return;
    setBusy('ask');
    try {
      const q = await rpc('records.ask', { accountId, question: text });
      setAsked(q);
      await server(q);
    } catch (e) { fail(e); }
    setBusy('');
  };
  const classify = async () => {
    const inbox = folders.find((f) => f.role === 'inbox');
    if (!inbox) return;
    stop.current = false; setBusy('classify'); setProgress({ classified: 0, checked: 0 });
    let cursor: string | undefined, classified = 0, checked = 0;
    try {
      do {
        const res = await rpc('records.classify', { accountId, folderId: inbox.id, cursor });
        cursor = res.cursor; classified += res.classified; checked += res.checked;
        setProgress({ classified, checked });
        await loadRecords(accountId);
        // Pages that are already classified cost nothing, so only new verdicts count towards the limit.
      } while (cursor && classified < BATCH && !stop.current);
      onToast(t(`صُنّفت ${classified} رسالة`, `${classified} messages classified`));
    } catch (e) { fail(e); }
    setBusy('');
  };
  const open = async (r: MailRecord) => {
    try { const at = await rpc('records.locate', { accountId, key: r.key }); onOpen(at.folderId, at.id); } catch (e) { fail(e); }
  };

  return (
    <section className="organizer" aria-label={t('التصنيفات والبحث', 'Organise and search')}>
      <header>
        <div className="row"><h2 className="grow">{t('التصنيفات والبحث', 'Organise and search')}</h2>
          <label className="check"><input type="checkbox" checked={autoClassify()} onChange={(e) => void setAutoClassify(e.target.checked).catch(fail)} /> {t('صنّف البريد الجديد تلقائيًا', 'Classify new mail automatically')}</label>
          {busy === 'classify' ? <Btn icon={Square} onClick={() => { stop.current = true; }}>{t(`إيقاف (${progress.classified} من ${progress.checked})`, `Stop (${progress.classified} of ${progress.checked})`)}</Btn>
            : <Btn variant="ai" icon={Zap} disabled={!!busy} onClick={() => void classify()}>{t('صنّف رسائل الوارد القديمة', 'Classify older inbox mail')}</Btn>}
          <Btn icon={X} variant="ghost" title={t('رجوع للبريد', 'Back to mail')} onClick={onClose} /></div>
        {autoClassify() && <p className="muted small">{t('يُرسل نص كل رسالة جديدة إلى مزوّد الذكاء الاصطناعي مرة واحدة، وتُحفظ النتيجة على جهازك.', 'The text of each new message is sent to the AI provider once; the result is kept on your computer.')}</p>}
        <form className="row" onSubmit={(e) => { e.preventDefault(); void server(query); }}>
          <label className="search grow"><Search size={16} /><input type="search" dir="auto" autoFocus value={text} aria-label={t('بحث ذكي', 'Smart search')} onChange={(e) => { setText(e.target.value); setAsked(null); }}
            placeholder={t('كلمات، أو from:الاسم، أو جملة مثل: مطالبات بوبا المرفوضة الشهر الماضي', 'Words, from:name, or a sentence like: rejected Bupa claims last month')} /></label>
          <Btn type="submit" icon={Search} busy={busy === 'server'} disabled={!!busy || !text.trim()}>{t('ابحث في كل البريد', 'Search all mail')}</Btn>
          <Btn variant="ai-go" icon={Sparkles} busy={busy === 'ask'} disabled={!!busy || !text.trim()} onClick={() => void ask()}>{t('افهم جملتي', 'Understand my sentence')}</Btn>
        </form>
        {asked && <p className="understood"><Sparkles size={14} />{[...asked.groups.map((g) => g.join(' / ')), asked.from && `${t('من', 'from')}: ${asked.from}`, asked.tag && `#${asked.tag}`, asked.topic && topicNames()[asked.topic as Topic],
          asked.priority && priorityNames()[asked.priority as TriagePriority], asked.status && statusNames()[asked.status as TicketStatus], asked.after && `${t('بعد', 'after')} ${asked.after}`, asked.before && `${t('قبل', 'before')} ${asked.before}`].filter(Boolean).map((x, i) => <span className="chip" key={i}><bdi>{x}</bdi></span>)}</p>}
      </header>
      <div className="org-body">
        <nav className="facets scroll" aria-label={t('تصفية', 'Filters')}>{facets.map(([f, title, names]) => {
          const list = counts(f);
          return !!list.length && <div key={f}><h3>{title}</h3>{list.slice(0, 20).map(([v, n]) =>
            <button type="button" key={v} aria-pressed={picked[f] === v} onClick={() => toggle(f, v)}><bdi className="grow ellipsis">{names[v] ?? v}</bdi><small>{n}</small></button>)}</div>;
        })}</nav>
        <div className="results scroll">
          {!shown.length && <Empty icon={Inbox}>{searching ? t('لا نتائج على جهازك. جرّب «ابحث في كل البريد».', 'Nothing on this computer. Try “Search all mail”.') : t('لا توجد رسائل مصنّفة بعد. صنّف الوارد، أو ضع علاماتك من داخل أي رسالة.', 'Nothing organised yet. Classify the inbox, or mark a message you open.')}</Empty>}
          {shown.slice(0, SHOWN).map((r) => <button type="button" className="found" key={r.key} onClick={() => void open(r)}>
            <Avatar a={r.from} />
            <span className="grow">
              <span className="row"><bdi className="grow ellipsis who-name">{label(r.from)}</bdi><time>{shortDate(r.date)}</time></span>
              <span className="ellipsis subject" dir="auto">{r.subject || t('(بدون موضوع)', '(no subject)')}</span>
              <span className="ellipsis preview" dir="auto">{r.note || r.preview}</span>
              <RecordMarks r={r} />
            </span>
          </button>)}
          {shown.length > SHOWN && <p className="muted center">{t(`يظهر أول ${SHOWN} من ${shown.length}. ضيّق البحث لرؤية الباقي.`, `Showing ${SHOWN} of ${shown.length}. Narrow the search to see the rest.`)}</p>}
        </div>
      </div>
    </section>
  );
}

export function RecordMarks({ r, hidePriority }: { r: MailRecord; hidePriority?: boolean }) {
  const own = r.priority, priority = hidePriority ? undefined : own ?? (r.decision?.priority === 'urgent' || r.decision?.priority === 'action' ? r.decision.priority : undefined);
  const tags = [...new Set([...r.tags, ...(r.decision?.labels ?? [])])];
  const autoTag = r.auto && r.auto.did !== 'skipped' ? { replied: t('رُدّ آليًا', 'Auto-replied'), drafted: t('مسودة رد جاهزة', 'Reply drafted'), forwarded: t('حُوّلت آليًا', 'Auto-forwarded'), failed: t('تعذّر الإجراء الآلي', 'Automation failed') }[r.auto.did] : '';
  if (!priority && !r.status && !r.who && !tags.length && !r.decision?.phishing && !r.decision?.spam && !autoTag) return null;
  return <span className="marks">
    {r.decision?.phishing ? <span className="tag urgent">{t('احتمال احتيال', 'Possible fraud')}</span> : r.decision?.spam && <span className="tag urgent">{t('مزعجة', 'Spam')}</span>}
    {autoTag && <span className={`tag ${r.auto!.did === 'failed' ? 'urgent' : 'st-done'}`}>{autoTag}</span>}
    {r.status && <span className={`tag st-${r.status}`}>{statusNames()[r.status]}</span>}
    {priority && <span className={`tag ${priority}`}>{priorityNames()[priority]}</span>}
    {tags.slice(0, 3).map((x) => <bdi className="tag own" key={x} style={labelStyle(x)}>{x}</bdi>)}
    {r.who && <bdi className="tag">{r.who}</bdi>}
  </span>;
}
