import { Bold, Italic, Link2, List, ListOrdered, Maximize2, Minimize2, Paperclip, Send, PenLine, Square, Underline, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AccountConfig, Address, AiLang, AttachmentData, MessageFull, MessageRef, OutgoingMessage, Tone } from '../../../shared/types.ts';
import { remember } from '../contacts.ts';
import { fileSize, prefs, savePrefs, t, type Prefs } from '../i18n.ts';
import {
  cleanForEditor, cleanHtml, emailForAi, fileToBase64, finalizeHtml, frameDoc, hasCid, MAIL_FONTS, quoteHtml, recipients, replaceCids, replySubject, splitDraft, textToHtml, type ComposeMode,
} from '../mail.ts';
import { errorText, rpc } from '../rpc.ts';
import { ToneLang, useAi } from './ai.tsx';
import type { AiReply } from './Reader.tsx';
import { AddressInput, Btn } from './ui.tsx';

export interface ComposeStart { mode: ComposeMode; account: AccountConfig; original?: MessageFull; to?: Address[]; ai?: AiReply }
/** Where a stored draft lives. Message ids mean nothing outside their own account. */
type Draft = MessageRef & { accountId: string };
interface Props { start: ComposeStart; accounts: AccountConfig[]; onClose: () => void; onToast: (text: string, error?: boolean) => void; onChanged: () => void }
type File_ = AttachmentData & { contentId?: string };

const MAX_BYTES = 25 * 1024 * 1024;
/** How long a message can still be taken back; nothing leaves the computer before it ends. */
const UNDO_SECONDS = 10;
const bytes = (a: File_) => a.base64.length * 0.75;

export function Composer({ start, accounts, onClose, onToast, onChanged }: Props) {
  const { mode, original: o } = start;
  const isReply = mode === 'reply' || mode === 'replyAll';
  const init = useMemo(() => {
    if (mode === 'draft' && o) return { to: o.to, cc: o.cc, bcc: o.bcc, subject: o.subject };
    const r = o ? recipients(mode, o, start.account) : { to: start.to ?? [], cc: [] };
    return { ...r, bcc: [] as Address[], subject: o ? replySubject(mode, o.subject) : '' };
  }, []);
  const [account, setAccount] = useState(start.account);
  const [to, setTo] = useState(init.to);
  const [cc, setCc] = useState(init.cc);
  const [bcc, setBcc] = useState(init.bcc);
  const [showCc, setShowCc] = useState(!!init.cc.length || !!init.bcc.length);
  const [subject, setSubject] = useState(init.subject);
  const [files, setFiles] = useState<File_[]>([]);
  const [quote, setQuote] = useState('');
  const [withQuote, setWithQuote] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState<'' | 'send' | 'draft'>('');
  const [big, setBig] = useState(false);
  const [font, setFont] = useState(prefs.mailFont);
  const [closing, setClosing] = useState(false);
  const [draftRef, setDraftRef] = useState<Draft | undefined>(mode === 'draft' && o ? { accountId: start.account.id, folderId: o.folderId, id: o.id } : undefined);
  const editor = useRef<HTMLDivElement>(null);
  const dirty = useRef(false);
  const sending = useRef(false);
  /** Seconds left to take the message back; 0 while it is being delivered. */
  const [leaving, setLeaving] = useState<number | null>(null);
  const timer = useRef(0);
  useEffect(() => () => clearInterval(timer.current), []);

  // ---------- Initial content ----------
  useEffect(() => {
    const el = editor.current!;
    const sig = start.account.signature?.trim();
    if (mode === 'draft' && o) {
      const parts = splitDraft(o.html ?? textToHtml(o.text ?? ''));
      el.innerHTML = cleanForEditor(parts.body);
      setQuote(cleanHtml(parts.quote));
    } else {
      el.innerHTML = `<div data-si-body><br></div>${sig ? `<br><div data-si-sig>${textToHtml(sig)}</div>` : ''}`;
      if (o) setQuote(quoteHtml(o));
    }
    if (start.ai) void draft(start.ai);
    else if (isReply) { el.focus(); getSelection()?.collapse(el.firstChild, 0); }
    return loadFiles();
  }, []);

  const loadFiles = (): (() => void) => {
    let live = true;
    const el = editor.current!;
    // Some clients put a Content-ID on ordinary attachments; only one the HTML uses is really inline.
    const cidOf = (a: { contentId?: string }) => (a.contentId && hasCid(o?.html ?? '', a.contentId) ? a.contentId : undefined);
    // Replies carry only the images shown inside the quote; forwards and drafts carry everything.
    const need = o?.attachments.filter((a) => !isReply || cidOf(a)) ?? [];
    if (o && need.length) {
      setLoading(true); setLoadError('');
      Promise.all(need.map(async (a) => ({ ...await rpc('mail.attachment', { accountId: start.account.id, folderId: o.folderId, id: o.id, attachmentId: a.id }), contentId: cidOf(a) })))
        .then((got) => {
          if (!live) return;
          // Images inside the editable part of a draft go back to data: URLs so they are visible while editing.
          const used = new Set<string>();
          el.querySelectorAll<HTMLImageElement>('img[data-si-src^="cid:"]').forEach((img) => {
            const f = got.find((x) => x.contentId === img.dataset.siSrc!.slice(4));
            if (f) { used.add(f.contentId!); img.src = `data:${f.mime};base64,${f.base64}`; img.removeAttribute('data-si-src'); }
          });
          setFiles((cur) => [...got.filter((f) => !f.contentId || !used.has(f.contentId)), ...cur]);
        })
        .catch((e) => live && setLoadError(errorText(e)))
        .finally(() => live && setLoading(false));
    }
    return () => { live = false; };
  };

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current || sending.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  // ---------- AI ----------
  const ai = useAi();
  const [notes, setNotes] = useState(start.ai?.notes ?? '');
  const [tone, setTone] = useState<Tone>(start.ai?.tone ?? 'neutral');
  const [lang, setLang] = useState<AiLang>(start.ai?.lang ?? 'auto');
  const [before, setBefore] = useState<string | null>(null);

  /** The user's own text, excluding the signature. Recreated if editing removed it. */
  const bodyEl = (): HTMLElement => {
    const el = editor.current!;
    let b = el.querySelector<HTMLElement>('[data-si-body]');
    if (!b) {
      b = document.createElement('div');
      b.dataset.siBody = '';
      const sig = el.querySelector('[data-si-sig]');
      while (el.firstChild && el.firstChild !== sig) b.append(el.firstChild);
      el.prepend(b);
    }
    return b;
  };
  const apply = async (task: Parameters<typeof ai.run>[0]) => {
    if (ai.busy) return;
    const snapshot = editor.current!.innerHTML;
    const target = bodyEl();
    const res = await ai.run(task, (s) => { target.innerHTML = textToHtml(s); });
    if (res === null) { editor.current && (editor.current.innerHTML = snapshot); return; }
    setBefore(snapshot);
    dirty.current = true;
  };
  const signName = account.name;
  const draft = (a: AiReply, change?: string) => {
    const previous = change ? bodyEl().innerText.trim() : undefined;
    return apply(o && isReply
      ? { kind: 'reply', email: emailForAi(o), notes: a.notes, lang: a.lang, tone: a.tone, signName, previous, change }
      : { kind: 'compose', notes: a.notes, lang: a.lang, tone: a.tone, signName, previous, change });
  };
  const rewrite = (instruction: string) => {
    const text = bodyEl().innerText.trim();
    if (!text) return onToast(t('اكتب نصًا أولًا', 'Write something first'), true);
    void apply({ kind: 'rewrite', text, instruction });
  };

  // ---------- Send / save ----------
  const build = (): OutgoingMessage => {
    const q = withQuote ? quote : '';
    const { html, text, inline } = finalizeHtml(editor.current!, q, font);
    const attached = files.filter((f) => !f.contentId || hasCid(html, f.contentId));
    // A stored draft no longer knows its original; the last reference is the message it answers.
    const inReplyTo = isReply ? o?.messageId : mode === 'draft' ? o?.references.at(-1) : undefined;
    return {
      to, cc, bcc, subject, html, text, attachments: [...attached, ...inline],
      inReplyTo, references: isReply && inReplyTo ? [...(o?.references ?? []), inReplyTo] : mode === 'draft' ? o?.references : undefined,
    };
  };
  const blocked = !!busy || ai.busy || loading || !!loadError;
  /** Text left in an address box is not a recipient yet, and must not be dropped silently. */
  const pendingAddress = () => {
    const left = [...document.querySelectorAll<HTMLInputElement>('.composer .addr input')].find((i) => i.value.trim());
    if (left) { left.focus(); onToast(t(`العنوان «${left.value.trim()}» غير مكتمل`, `The address “${left.value.trim()}” is not complete`), true); }
    return !!left;
  };
  const send = async () => {
    if (sending.current || blocked || pendingAddress()) return;
    if (!to.length && !cc.length && !bcc.length) return onToast(t('أضف مستلمًا واحدًا على الأقل', 'Add at least one recipient'), true);
    const body = bodyEl().innerText;
    if (/\[[^\]\n]{2,40}\]/.test(body) && !confirm(t('النص فيه خانات بين أقواس [ ] لم تُملأ. إرسال على أي حال؟', 'The text still has [placeholders]. Send anyway?'))) return;
    if (!subject.trim() && !confirm(t('الرسالة بدون موضوع. إرسال؟', 'No subject. Send anyway?'))) return;
    const message = build();
    if (message.attachments.reduce((n, a) => n + bytes(a), 0) > MAX_BYTES) return onToast(t('حجم المرفقات أكبر من 25 ميجابايت', 'Attachments exceed 25 MB'), true);
    sending.current = true;
    setBusy('send');
    setLeaving(UNDO_SECONDS);
    // Counted against the clock: timers in a background tab run late.
    const at = Date.now() + UNDO_SECONDS * 1000;
    timer.current = window.setInterval(() => {
      const left = Math.ceil((at - Date.now()) / 1000);
      if (left > 0) return setLeaving(left);
      clearInterval(timer.current);
      setLeaving(0);
      void deliver(message);
    }, 200);
  };
  const undoSend = () => {
    clearInterval(timer.current);
    sending.current = false;
    setLeaving(null); setBusy('');
  };
  const deliver = async (message: OutgoingMessage) => {
    try {
      const sameAccount = account.id === start.account.id;
      const res = await rpc('mail.send', {
        accountId: account.id, message,
        answered: isReply && o && sameAccount ? { folderId: o.folderId, id: o.id } : undefined,
        draft: ownDraft(),
      });
      remember([...to, ...cc, ...bcc]);
      dirty.current = false;
      onToast(res.warning ?? t('تم الإرسال', 'Sent'), !!res.warning);
      window.dispatchEvent(new Event('si-sent'));
      onChanged();
      onClose();
    } catch (e) { onToast(errorText(e), true); setBusy(''); setLeaving(null); sending.current = false; }
  };
  // Leaving an address box turns its text into a recipient; the latest render then sends with it included.
  const latest = useRef({ send });
  latest.current = { send };
  const requestSend = () => {
    if (document.activeElement?.closest('.addr')) (document.activeElement as HTMLElement).blur();
    setTimeout(() => void latest.current.send());
  };
  const ownDraft = (): MessageRef | undefined => (draftRef?.accountId === account.id ? { folderId: draftRef.folderId, id: draftRef.id } : undefined);
  const saveDraft = async (thenClose: boolean) => {
    if (sending.current || blocked) return;
    if (pendingAddress()) return setClosing(false);
    setBusy('draft');
    dirty.current = false; // anything typed while saving marks it again
    try {
      const ref = await rpc('mail.saveDraft', { accountId: account.id, message: build(), replaces: ownDraft() });
      setDraftRef(ref ? { ...ref, accountId: account.id } : undefined);
      onToast(t('حُفظت المسودة', 'Draft saved'));
      onChanged();
      if (thenClose) return onClose();
    } catch (e) { dirty.current = true; onToast(errorText(e), true); }
    setBusy(''); setClosing(false);
  };
  const close = () => { if (dirty.current) setClosing(true); else onClose(); };

  const addFiles = async (list: FileList | File[]) => {
    const got = await Promise.all([...list].map(async (f): Promise<File_> => ({ filename: f.name, mime: f.type || 'application/octet-stream', base64: await fileToBase64(f) })));
    setFiles((cur) => [...cur, ...got]);
    dirty.current = true;
  };
  const cmd = (name: string, value?: string) => { editor.current!.focus(); document.execCommand(name, false, value); dirty.current = true; };
  const link = () => {
    const url = prompt(t('الرابط:', 'Link:'), 'https://');
    if (url && /^(https?:|mailto:)/i.test(url)) cmd('createLink', url);
  };
  const touch = () => { dirty.current = true; };
  const visible = files.filter((f) => !f.contentId);
  const preview = useMemo(() => frameDoc(replaceCids(quote, new Map(files.filter((f) => f.contentId).map((f) => [f.contentId!, `data:${f.mime};base64,${f.base64}`]))), false), [quote, files]);

  return (<>
    {leaving !== null && <div className="undo-send" role="region" aria-label={t('إرسال الرسالة', 'Sending the message')}>
      {leaving > 0 ? <>
        <span role="status">{t('سيتم إرسال الرسالة', 'Your message will be sent')}</span>
        <b aria-hidden>{leaving}</b>
        <Btn icon={Undo2} onClick={undoSend}>{t('تراجع', 'Undo')}</Btn>
      </> : <span role="status">{t('جاري الإرسال…', 'Sending…')}</span>}
    </div>}
    {/* Hidden, not closed, while it can still be taken back: undo returns it exactly as it was. */}
    <div hidden={leaving !== null} className={`composer ${big ? 'big' : ''}`} role="dialog" aria-label={t('رسالة', 'Message')}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !(e.target as Element).closest('.compose-ai')) { e.preventDefault(); requestSend(); } }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void addFiles(e.dataTransfer.files); } }}>
      <header>
        <b className="grow">{{ new: t('رسالة جديدة', 'New message'), draft: t('مسودة', 'Draft'), reply: t('رد', 'Reply'), replyAll: t('رد على الكل', 'Reply all'), forward: t('إعادة توجيه', 'Forward') }[mode]}</b>
        <Btn icon={big ? Minimize2 : Maximize2} variant="ghost" title={big ? t('تصغير', 'Shrink') : t('تكبير', 'Expand')} onClick={() => setBig(!big)} />
        <Btn icon={X} variant="ghost" title={t('إغلاق', 'Close')} onClick={close} />
      </header>
      <div className="scroll">
        {accounts.length > 1 && <div className="line"><span>{t('من', 'From')}</span>
          <select value={account.id} disabled={mode === 'draft'} onChange={(e) => setAccount(accounts.find((a) => a.id === e.target.value)!)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}</select></div>}
        <div className="line"><span>{t('إلى', 'To')}</span><AddressInput name={t('إلى', 'To')} value={to} autoFocus={!isReply} onChange={(v) => { setTo(v); touch(); }} />
          {!showCc && <button type="button" className="linkish" onClick={() => setShowCc(true)}>{t('نسخة / مخفية', 'Cc / Bcc')}</button>}</div>
        {showCc && <><div className="line"><span>{t('نسخة', 'Cc')}</span><AddressInput name={t('نسخة', 'Cc')} value={cc} onChange={(v) => { setCc(v); touch(); }} /></div>
          <div className="line"><span>{t('مخفية', 'Bcc')}</span><AddressInput name={t('مخفية', 'Bcc')} value={bcc} onChange={(v) => { setBcc(v); touch(); }} /></div></>}
        <div className="line"><span>{t('الموضوع', 'Subject')}</span><input className="grow bare" dir="auto" aria-label={t('الموضوع', 'Subject')} value={subject} onChange={(e) => { setSubject(e.target.value); touch(); }} /></div>

        <section className={`compose-ai ai-card ${ai.busy ? 'busy' : ''}`}>
          <div className="row"><span className="spark"><PenLine size={18} /></span>
            <input className="grow" dir="auto" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label={t('تعليمات للذكاء الاصطناعي', 'Instructions for AI')}
              onKeyDown={(e) => { if (e.key === 'Enter' && !ai.busy && (notes.trim() || isReply)) { e.preventDefault(); void draft({ notes, tone, lang }); } }}
              placeholder={t('قول عايز تكتب إيه…', 'Say what you want to write…')} />
            {ai.busy ? <Btn icon={Square} onClick={ai.cancel}>{t('إيقاف', 'Stop')}</Btn>
              : <Btn variant="ai-go" disabled={!notes.trim() && !isReply} onClick={() => void draft({ notes, tone, lang })}>{t('اكتب', 'Write')}</Btn>}
          </div>
          <div className="row small"><ToneLang tone={tone} lang={lang} onTone={setTone} onLang={setLang} />
            <Btn variant="ai" disabled={ai.busy} onClick={() => rewrite('Make it shorter while keeping every point.')}>{t('أقصر', 'Shorter')}</Btn>
            <Btn variant="ai" disabled={ai.busy} onClick={() => rewrite('Make it more formal and respectful.')}>{t('أكثر رسمية', 'More formal')}</Btn>
            <Btn variant="ai" disabled={ai.busy} onClick={() => rewrite('Fix spelling, grammar and punctuation only. Do not change the wording otherwise.')}>{t('صحّح الأخطاء', 'Fix errors')}</Btn>
            <Btn variant="ai" disabled={ai.busy} onClick={() => rewrite('Translate it: into English if it is mainly Arabic, otherwise into Arabic. Use professional business language.')}>{t('ترجم', 'Translate')}</Btn>
            {before !== null && !ai.busy && <Btn icon={Undo2} variant="ghost" onClick={() => { editor.current!.innerHTML = before; setBefore(null); }}>{t('تراجع', 'Undo')}</Btn>}
          </div>
          {ai.error && <p className="error">{ai.error}</p>}
        </section>

        <div ref={editor} className="editor" contentEditable={!ai.busy && busy !== 'send'} suppressContentEditableWarning role="textbox" aria-multiline aria-label={t('نص الرسالة', 'Message text')} dir="auto" style={{ fontFamily: MAIL_FONTS[font] }}
          onInput={touch}
          onPaste={(e) => {
            const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
            const html = e.clipboardData.getData('text/html');
            if (imgs.length && !html) { e.preventDefault(); void Promise.all(imgs.map(async (f) => cmd('insertImage', `data:${f.type};base64,${await fileToBase64(f)}`))); }
            else if (html) { e.preventDefault(); cmd('insertHTML', cleanForEditor(html)); }
          }} />
        {quote && <details className="quoted" open={mode === 'forward'}>
          <summary><label><input type="checkbox" checked={withQuote} onChange={(e) => setWithQuote(e.target.checked)} /> {t('إرفاق الرسالة الأصلية', 'Include the original message')}</label></summary>
          <iframe title={t('الرسالة الأصلية', 'Original message')} sandbox="" srcDoc={preview} />
        </details>}
        {loadError && <div className="note warn"><span className="grow">{t('لم تُحمَّل مرفقات الرسالة: ', 'The attachments did not load: ')}{loadError}</span>
          <Btn onClick={() => void loadFiles()}>{t('إعادة المحاولة', 'Retry')}</Btn><Btn onClick={() => setLoadError('')}>{t('المتابعة بدونها', 'Continue without them')}</Btn></div>}
        {(!!visible.length || loading) && <div className="files">{loading && <span className="muted">{t('جاري تحميل المرفقات…', 'Loading attachments…')}</span>}
          {visible.map((f, i) => <span className="chip" key={i}><Paperclip size={14} /><bdi>{f.filename}</bdi><small dir="ltr">{fileSize(bytes(f))}</small><button type="button" aria-label={t('إزالة', 'Remove')} onClick={() => { setFiles(files.filter((x) => x !== f)); touch(); }}>×</button></span>)}</div>}
      </div>
      <footer>
        <Btn variant="primary" icon={Send} disabled={blocked} title={t('إرسال (Ctrl+Enter)', 'Send (Ctrl+Enter)')} onClick={requestSend}>{t('إرسال', 'Send')}</Btn>
        <label className="btn icon ghost" title={t('إرفاق ملف', 'Attach')}><Paperclip size={17} /><input type="file" multiple hidden onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ''; }} /></label>
        <span className="sep" />
        <Btn icon={Bold} variant="ghost" title={t('عريض', 'Bold')} onClick={() => cmd('bold')} />
        <Btn icon={Italic} variant="ghost" title={t('مائل', 'Italic')} onClick={() => cmd('italic')} />
        <Btn icon={Underline} variant="ghost" title={t('تحته خط', 'Underline')} onClick={() => cmd('underline')} />
        <Btn icon={List} variant="ghost" title={t('قائمة', 'Bullets')} onClick={() => cmd('insertUnorderedList')} />
        <Btn icon={ListOrdered} variant="ghost" title={t('قائمة مرقمة', 'Numbered')} onClick={() => cmd('insertOrderedList')} />
        <Btn icon={Link2} variant="ghost" title={t('رابط', 'Link')} onClick={link} />
        <select className="font" title={t('خط الرسالة', 'Message font')} aria-label={t('خط الرسالة', 'Message font')} value={font} onChange={(e) => { const mailFont = e.target.value as Prefs['mailFont']; setFont(mailFont); void savePrefs({ mailFont }); }}>
          <option value="thmanyah">{t('ثمانية', 'Thmanyah')}</option><option value="plex">IBM Plex</option><option value="classic">Segoe UI</option></select>
        <span className="grow" />
        <Btn variant="ghost" busy={busy === 'draft'} disabled={blocked} onClick={() => void saveDraft(false)}>{t('حفظ كمسودة', 'Save draft')}</Btn>
      </footer>
      {closing && <div className="ask" role="alertdialog"><p>{t('عايز تحفظ الرسالة كمسودة؟', 'Save this message as a draft?')}</p><div className="row">
        <Btn variant="primary" busy={busy === 'draft'} disabled={blocked} onClick={() => void saveDraft(true)}>{t('حفظ', 'Save')}</Btn>
        <Btn variant="danger" onClick={onClose}>{t('تجاهل', 'Discard')}</Btn><Btn onClick={() => setClosing(false)}>{t('رجوع', 'Cancel')}</Btn></div></div>}
    </div>
  </>);
}
