/** Finds the other messages of a conversation: replies, reminders, forwards and the original with its files. */
import { normalize } from '../../shared/search.ts';
import type { Address, Folder, MessageFull, MessageSummary } from '../../shared/types.ts';
import type { MailProvider } from './providers/provider.ts';

const MAX = 30;

export const baseSubject = (s: string): string =>
  normalize(s.replace(/^(\s*(re|fw|fwd|aw|رد|إعادة توجيه|اعادة توجيه)\s*(\[\d+\])?\s*[:：]\s*)+/i, '')).replace(/\s+/g, ' ').trim();

const people = (m: { from: Address; to: Address[] }) => [m.from, ...m.to].map((a) => a.address.toLowerCase()).filter(Boolean);

export async function findThread(p: MailProvider, folders: Folder[], open: MessageFull, me: string): Promise<MessageSummary[]> {
  // Where a conversation normally lives first; the owner's own folders after.
  const order = ['inbox', 'sent', 'archive'];
  const rank = (f: Folder) => (f.id === open.folderId ? -1 : f.role ? order.indexOf(f.role) : order.length);
  const places = folders.filter((f) => f.id === open.folderId || !['drafts', 'trash', 'junk'].includes(f.role ?? '')).sort((a, b) => rank(a) - rank(b)).slice(0, 8);
  const subject = baseSubject(open.subject);
  const linked = new Set([...open.references, ...(open.messageId ? [open.messageId] : [])]);
  // The same subject between strangers is another conversation ("Invoice"), so someone other than me must be shared.
  const others = new Set(people(open).filter((a) => a !== me.toLowerCase()));
  const found = new Map<string, MessageSummary>();
  const self = (m: MessageSummary) => (m.folderId === open.folderId && m.id === open.id) || (!!open.messageId && m.messageId === open.messageId);
  const add = (m: MessageSummary) => { if (!self(m) && found.size < MAX) found.set(m.messageId || `${m.folderId}/${m.id}`, m); };

  const fetched = async (folderId: string, id: string) => {
    const { cc: _c, bcc: _b, replyTo: _r, html: _h, text: _t, attachments: _a, references: _f, ...summary } = await p.getMessage(folderId, id);
    add(summary);
  };
  // Folders are asked together: one after another, a distant server takes most of a minute.
  const main = places.slice(0, 4);
  // Answers to the open message, linked by the mail itself: my own reply is found even after the subject changed.
  const replies = open.messageId ? main.map(async (f) => {
    for (const id of await p.findReplies(f.id, open.messageId!).catch(() => [])) await fetched(f.id, id).catch(() => {});
  }) : [];
  // One folder the server cannot search must not hide the rest.
  const searches = subject ? places.map((f) => p.listMessages({ folderId: f.id, limit: MAX, search: subject.replace(/"/g, ' ') }).then((x) => x.items, () => [])) : [];
  const [, pages] = await Promise.all([Promise.all(replies), Promise.all(searches)]);
  // Added in folder order, so the same conversation is listed the same way every time.
  for (const m of pages.flat()) if (baseSubject(m.subject) === subject && ((m.messageId && linked.has(m.messageId)) || people(m).some((a) => others.has(a)))) add(m);
  // Earlier messages this one answers, found by id even where the subject was changed or cannot be searched.
  const missing = open.references.filter((id) => id !== open.messageId && !found.has(id)).slice(-4);
  await Promise.all(missing.map(async (messageId) => {
    for (const f of main) {
      const id = await p.findByMessageId(f.id, messageId).catch(() => undefined);
      if (id) return fetched(f.id, id).catch(() => {});
    }
  }));
  return [...found.values()].sort((a, b) => a.date.localeCompare(b.date));
}
