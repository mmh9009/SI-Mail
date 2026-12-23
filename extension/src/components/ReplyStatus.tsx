/** At a glance, on any message of a conversation: whom the owner answered, and who is still waiting. */
import { Clock, CornerUpLeft } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Address, MessageFull, MessageSummary } from '../../../shared/types.ts';
import { longDate, t } from '../i18n.ts';
import { label } from '../mail.ts';
import { rpc } from '../rpc.ts';

interface Props { accountId: string; me: string; sentId?: string; message: MessageFull; thread: MessageSummary[] }

export function ReplyStatus({ accountId, me, sentId, message, thread }: Props) {
  const mine = (m: MessageSummary) => m.folderId === sentId || m.from.address.toLowerCase() === me.toLowerCase();
  const all: MessageSummary[] = [message, ...thread];
  const replies = all.filter(mine);
  /** Lists carry only "To", so each of my replies is read for its "Cc" too. */
  const [copied, setCopied] = useState(new Map<string, Address[]>());
  useEffect(() => {
    let live = true;
    void Promise.all(replies.slice(-6).map((m) => rpc('mail.get', { accountId, folderId: m.folderId, id: m.id }).then((f) => [`${m.folderId}/${m.id}`, f.cc] as const, () => undefined)))
      .then((x) => live && setCopied(new Map(x.filter((y) => !!y))));
    return () => { live = false; };
  }, [accountId, thread]);

  // For everyone who wrote to me: their newest message, and my first answer to them after it.
  const latest = new Map<string, MessageSummary>();
  for (const m of all.filter((x) => !mine(x) && x.from.address).sort((a, b) => a.date.localeCompare(b.date))) latest.set(m.from.address.toLowerCase(), m);
  const people = [...latest].map(([address, theirs]) => ({
    who: label(theirs.from),
    answer: replies.filter((r) => r.date > theirs.date && [...r.to, ...(copied.get(`${r.folderId}/${r.id}`) ?? [])].some((a) => a.address.toLowerCase() === address)).sort((a, b) => a.date.localeCompare(b.date))[0],
    // The server remembers an answer even when the reply itself cannot be found.
    marked: theirs.answered,
  }));
  if (!people.length) return null;
  return (
    <ul className="reply-status" aria-label={t('حالة ردّك', 'Your replies')}>
      {people.map((p) => <li key={p.who} className={p.answer || p.marked ? 'done' : 'waiting'}>
        {p.answer || p.marked ? <CornerUpLeft size={15} /> : <Clock size={15} />}
        <span>{p.answer || p.marked ? t('رددت على', 'You replied to') : t('لم ترد بعد على', 'Not yet answered:')} <bdi><b>{p.who}</b></bdi>{p.answer && <time> · {longDate(p.answer.date)}</time>}</span>
      </li>)}
    </ul>
  );
}
