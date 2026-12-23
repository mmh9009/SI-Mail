/** The rest of a conversation around the open message; each one can be read, its files taken and answered. */
import { ChevronDown, Forward, Paperclip, Reply, ReplyAll } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MessageFull, MessageSummary } from '../../../shared/types.ts';
import { shortDate, t } from '../i18n.ts';
import { hasCid, label, type ComposeMode } from '../mail.ts';
import { errorText, rpc } from '../rpc.ts';
import { Body, Files } from './Message.tsx';
import { Avatar, Btn, Spinner } from './ui.tsx';

/** Kept while the app is open: a message seen before shows its conversation at once, and it stays put. */
const threads = new Map<string, MessageSummary[]>();
const bodies = new Map<string, MessageFull>();
const keep = <T,>(map: Map<string, T>, key: string, value: T) => { map.delete(key); map.set(key, value); if (map.size > 60) map.delete(map.keys().next().value!); };

export function useThread(accountId: string, m: MessageFull): { items: MessageSummary[]; loading: boolean } {
  const key = JSON.stringify([accountId, m.folderId, m.id]);
  const [state, setState] = useState<{ items: MessageSummary[]; loading: boolean }>(() => ({ items: threads.get(key) ?? [], loading: !threads.has(key) }));
  // A reply just sent belongs to the conversation on screen.
  const [sent, setSent] = useState(0);
  useEffect(() => { const f = () => setSent((n) => n + 1); window.addEventListener('si-sent', f); return () => window.removeEventListener('si-sent', f); }, []);
  useEffect(() => {
    let live = true;
    // The conversation is an addition: the open message must not suffer if the search fails.
    rpc('mail.thread', { accountId, folderId: m.folderId, id: m.id }).then((items) => {
      keep(threads, key, items);
      // Nothing new: leave what is on screen alone.
      if (live) setState((old) => (!old.loading && JSON.stringify(old.items) === JSON.stringify(items) ? old : { items, loading: false }));
    }, () => live && setState((old) => ({ items: old.items, loading: false })));
    return () => { live = false; };
  }, [accountId, m.folderId, m.id, sent]);
  return state;
}

interface Props { accountId: string; summary: MessageSummary; mine: boolean; onCompose: (mode: ComposeMode, m: MessageFull) => void; onMailto: (address: string) => void; onError: (s: string) => void }

export function ThreadItem({ accountId, summary: s, mine, onCompose, onMailto, onError }: Props) {
  const [open, setOpen] = useState(false);
  const key = JSON.stringify([accountId, s.folderId, s.id]);
  const [full, setFull] = useState<MessageFull | undefined>(() => bodies.get(key));
  const [failed, setFailed] = useState('');
  // Attachments are shown even while closed: they are often why the older message is needed.
  const need = open || s.hasAttachments;
  useEffect(() => {
    if (!need || full) return;
    let live = true;
    setFailed('');
    rpc('mail.get', { accountId, folderId: s.folderId, id: s.id }).then((x) => { keep(bodies, key, x); if (live) setFull(x); }, (e) => live && setFailed(errorText(e)));
    return () => { live = false; };
  }, [need, open]);
  const files = full?.attachments.filter((a) => !(a.inline && a.contentId && hasCid(full.html ?? '', a.contentId))) ?? [];
  return (
    <div className={`paper convo-item ${mine ? 'mine' : ''}`}>
      <button type="button" className="convo-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Avatar a={s.from} />
        <span className="grow">
          <span className="row"><bdi className="grow ellipsis who-name">{mine ? t(`ردّك إلى ${s.to.map(label).join('، ')}`, `Your reply to ${s.to.map(label).join(', ')}`) : label(s.from)}</bdi>{s.hasAttachments && <Paperclip size={14} className="muted" />}<time>{shortDate(s.date)}</time><ChevronDown size={16} className="muted" /></span>
          <span className="ellipsis muted" dir="auto">{open ? s.subject : s.preview || s.subject}</span>
        </span>
      </button>
      {open && (full ? <>
        <Body key={full.id} accountId={accountId} message={full} onMailto={onMailto} onError={onError} />
        <div className="row convo-actions">
          <Btn icon={Reply} onClick={() => onCompose('reply', full)}>{t('رد', 'Reply')}</Btn>
          <Btn icon={ReplyAll} onClick={() => onCompose('replyAll', full)}>{t('رد على الكل', 'Reply all')}</Btn>
          <Btn icon={Forward} onClick={() => onCompose('forward', full)}>{t('إعادة توجيه', 'Forward')}</Btn>
        </div>
      </> : failed ? <p className="error">{failed}</p> : <Spinner />)}
      {full && !!files.length && <Files accountId={accountId} message={full} files={files} onError={onError} />}
    </div>
  );
}
