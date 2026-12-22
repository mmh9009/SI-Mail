import {
  Archive, Flag, FolderInput, Forward, Image, ListChecks, Languages, MailOpen, MessageCircleQuestion, Printer,
  Reply, ReplyAll, ShieldAlert, Sparkles, Square, TextQuote, Trash2, X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AiLang, AiTask, AttachmentInfo, DecideView, Folder, MessageFull, Tone } from '../../../shared/types.ts';
import { fileSize, longDate, prefs, t } from '../i18n.ts';
import { bodyHtml, download, emailForAi, fmt, frameDoc, hasCid, hasRemoteContent, label, parseAddress, replaceCids, type ComposeMode } from '../mail.ts';
import { errorText, rpc } from '../rpc.ts';
import { AiText, CopyBtn, ToneLang, useAi } from './ai.tsx';
import { DecisionCard } from './Decide.tsx';
import { Avatar, Btn, Menu } from './ui.tsx';

export interface AiReply { notes: string; tone: Tone; lang: AiLang }
interface Props {
  accountId: string; message: MessageFull; folders: Folder[];
  onCompose: (mode: ComposeMode, m: MessageFull, ai?: AiReply) => void;
  onMailto: (address: string) => void;
  onFlag: () => void; onUnread: () => void; onDelete: () => void; onMove: (targetId: string) => void; onClose: () => void;
  onError: (s: string) => void;
  decide: DecideView | null; onDecision: () => void;
}

export function Reader(p: Props) {
  const { message: m, folders } = p;
  const role = folders.find((f) => f.id === m.folderId)?.role;
  const target = (r: string) => folders.find((f) => f.role === r && f.id !== m.folderId);
  const archive = target('archive'), junk = target('junk'), inbox = target('inbox');
  const [tasks, setTasks] = useState(0);
  const deciding = p.decide && p.decide.active !== 'off' && role !== 'sent' && role !== 'drafts' ? p.decide : null;
  const frame = useRef<HTMLIFrameElement>(null);
  const files = m.attachments.filter((a) => !(a.inline && a.contentId && hasCid(m.html ?? '', a.contentId)));
  return (
    <article className="reader">
      <header className="toolbar">
        <Btn icon={X} variant="ghost" className="only-narrow" title={t('رجوع', 'Back')} onClick={p.onClose} />
        <Btn icon={Reply} onClick={() => p.onCompose('reply', m)}>{t('رد', 'Reply')}</Btn>
        <Btn icon={ReplyAll} onClick={() => p.onCompose('replyAll', m)}>{t('رد على الكل', 'Reply all')}</Btn>
        <Btn icon={Forward} onClick={() => p.onCompose('forward', m)}>{t('إعادة توجيه', 'Forward')}</Btn>
        <span className="grow" />
        <Btn icon={Flag} variant="ghost" className={m.flagged ? 'flag-on' : ''} title={t('تمييز بعلم', 'Flag')} aria-pressed={m.flagged} onClick={p.onFlag} />
        <Btn icon={MailOpen} variant="ghost" title={t('تعليم كغير مقروء', 'Mark unread')} onClick={p.onUnread} />
        {archive && <Btn icon={Archive} variant="ghost" title={t('أرشفة', 'Archive')} onClick={() => p.onMove(archive.id)} />}
        {role === 'junk' && inbox ? <Btn icon={ShieldAlert} variant="ghost" title={t('ليست مزعجة', 'Not junk')} onClick={() => p.onMove(inbox.id)} />
          : junk && <Btn icon={ShieldAlert} variant="ghost" title={t('بريد مزعج', 'Junk')} onClick={() => p.onMove(junk.id)} />}
        <Menu icon={FolderInput} title={t('نقل إلى', 'Move to')} items={folders.filter((f) => f.id !== m.folderId).map((f) => ({ label: folderName(f), depth: f.depth, onPick: () => p.onMove(f.id) }))} />
        <Btn icon={Printer} variant="ghost" title={t('طباعة', 'Print')} onClick={() => frame.current?.contentWindow?.print()} />
        <Btn icon={Trash2} variant="ghost" title={t('حذف', 'Delete')} onClick={p.onDelete} />
      </header>
      <div className="scroll">
        <h1 dir="auto">{m.subject || t('(بدون موضوع)', '(no subject)')}</h1>
        {deciding && <DecisionCard key={`d-${m.id}`} accountId={p.accountId} m={m} auto={deciding.auto} onDecision={p.onDecision} onTasks={() => setTasks((n) => n + 1)}
          onReply={(notes) => p.onCompose('reply', m, { notes, tone: 'neutral', lang: 'auto' })} onArchive={archive && (() => p.onMove(archive.id))} onJunk={junk && (() => p.onMove(junk.id))} />}
        <AiCard key={`ai-${m.id}`} m={m} tasks={tasks} />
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
        <Body {...p} frameRef={frame} />
        {!!files.length && <Files {...p} files={files} />}
        </div>
        <QuickReply key={`qr-${m.id}`} onGo={(ai) => p.onCompose('reply', m, ai)} />
      </div>
    </article>
  );
}

export const folderName = (f: Folder): string => {
  const names = { inbox: t('الوارد', 'Inbox'), sent: t('المرسل', 'Sent'), drafts: t('المسودات', 'Drafts'), trash: t('المحذوفات', 'Trash'), junk: t('المزعج', 'Junk'), archive: t('الأرشيف', 'Archive') };
  return f.role ? names[f.role] : f.name;
};

function Body({ accountId, message: m, onMailto, onError, frameRef }: Props & { frameRef: React.RefObject<HTMLIFrameElement | null> }) {
  const [remote, setRemote] = useState(prefs.remoteImages);
  const [cids, setCids] = useState(new Map<string, string>());
  const html = useMemo(() => bodyHtml(m), [m.id, m.folderId, m.html, m.text]);
  const blocked = !remote && hasRemoteContent(html);

  useEffect(() => {
    let live = true;
    const used = m.attachments.filter((a) => a.contentId && a.mime.startsWith('image/') && hasCid(html, a.contentId));
    void Promise.all(used.map((a) => rpc('mail.attachment', { accountId, folderId: m.folderId, id: m.id, attachmentId: a.id })
      .then((d) => [a.contentId!, `data:${a.mime.replace(/[^\w/.+-]/g, '')};base64,${d.base64}`] as const)))
      .then((x) => { if (live && x.length) setCids(new Map(x)); }).catch((e) => { if (live) onError(errorText(e)); });
    return () => { live = false; };
  }, [accountId, m.id, html]);

  const onLoad = () => {
    const f = frameRef.current, doc = f?.contentDocument;
    if (!f || !doc) return;
    const fit = () => { const h = Math.min(doc.documentElement.offsetHeight + 4, 30_000); if (Math.abs(h - f.offsetHeight) > 3) f.style.height = `${h}px`; };
    fit();
    new ResizeObserver(fit).observe(doc.body);
    doc.addEventListener('click', (e) => {
      const href = (e.target as Element).closest?.('a')?.getAttribute('href') ?? '';
      if (!/^mailto:/i.test(href)) return;
      e.preventDefault();
      let to = href.slice(7).split('?')[0]!;
      try { to = decodeURIComponent(to); } catch { /* keep as is */ }
      if (parseAddress(to)) onMailto(to);
    });
  };
  return <>
    {blocked && <div className="note"><Image size={16} /><span className="grow">{t('حُجبت الصور الخارجية لحماية خصوصيتك.', 'Remote images are blocked to protect your privacy.')}</span><Btn onClick={() => setRemote(true)}>{t('عرض الصور', 'Show images')}</Btn></div>}
    {/* No allow-scripts: nothing in an email can execute. allow-same-origin only lets the app measure height and handle mailto. */}
    <iframe ref={frameRef} className="mail-body" title={t('نص الرسالة', 'Message body')} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals"
      srcDoc={frameDoc(replaceCids(html, cids), remote)} onLoad={onLoad} />
  </>;
}

function Files({ accountId, message: m, files, onError }: Props & { files: AttachmentInfo[] }) {
  const [busy, setBusy] = useState('');
  const get = async (a: AttachmentInfo) => {
    setBusy(a.id);
    try { download(await rpc('mail.attachment', { accountId, folderId: m.folderId, id: m.id, attachmentId: a.id })); } catch (e) { onError(errorText(e)); }
    setBusy('');
  };
  return <div className="files">{files.map((a) => (
    <Btn key={a.id} busy={busy === a.id} onClick={() => void get(a)} title={t('تنزيل', 'Download')}>{busy !== a.id && <Ext name={a.filename} />}<span><bdi>{a.filename}</bdi><small dir="ltr">{fileSize(a.size)}</small></span></Btn>
  ))}</div>;
}

const KINDS: [RegExp, string][] = [[/^pdf$/, 'pdf'], [/^(xlsx?|csv|ods)$/, 'sheet'], [/^(docx?|pptx?|txt|rtf)$/, 'doc'], [/^(zip|rar|7z)$/, 'zip']];
function Ext({ name }: { name: string }) {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'file').toLowerCase();
  return <span className={`ext ${KINDS.find(([r]) => r.test(ext))?.[1] ?? ''}`} aria-hidden>{ext.toUpperCase()}</span>;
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
        <span className="spark"><Sparkles size={18} /></span>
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

function QuickReply({ onGo }: { onGo: (ai: AiReply) => void }) {
  const [notes, setNotes] = useState('');
  const [tone, setTone] = useState<Tone>('neutral');
  const [lang, setLang] = useState<AiLang>('auto');
  const ideas = [t('موافق، نبدأ', 'Agreed, let’s start'), t('وصلت، شكرًا', 'Received, thank you'), t('محتاج وقت للمراجعة', 'I need time to review'), t('نعتذر، غير ممكن حاليًا', 'Sorry, not possible now')];
  const go = () => onGo({ notes: notes.trim(), tone, lang });
  return (
    <section className="ai-card quick">
      <label htmlFor="quick-notes"><span className="spark"><Sparkles size={18} /></span> {t('عايز ترد بإيه؟ اكتب بأي لهجة والذكاء الاصطناعي يصيغها', 'What do you want to say? Write it roughly and AI will draft it')}</label>
      <textarea id="quick-notes" dir="auto" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); }}
        placeholder={t('مثال: قوله موافقين بس نأجل الاجتماع للأسبوع الجاي', 'e.g. agree, but move the meeting to next week')} />
      <div className="ideas">{ideas.map((x) => <button key={x} type="button" onClick={() => setNotes((n) => (n.trim() ? `${n.trim()}، ${x}` : x))}>{x}</button>)}</div>
      <div className="row"><ToneLang tone={tone} lang={lang} onTone={setTone} onLang={setLang} /><span className="grow" /><Btn variant="ai-go" icon={Sparkles} onClick={go}>{t('جهّز الرد', 'Draft reply')}</Btn></div>
    </section>
  );
}
