/** Matching used by both sides: the engine indexes and the app filters with the same rules. */
import type { MailRecord, SmartQuery } from './types.ts';

/** Message-ID survives a move between folders; the folder position is only a fallback. */
export const recordKey = (accountId: string, m: { messageId?: string; folderId: string; id: string }): string =>
  JSON.stringify([accountId, m.messageId || `${m.folderId}/${m.id}`]);

/** Arabic is typed many ways (أ/ا, ة/ه, ى/ي, tashkeel, Arabic digits); compare all of them as one. */
export const normalize = (s: string): string => s.toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/[ىئ]/g, 'ي').replace(/ؤ/g, 'و')
  .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660));

/** Every word must appear (quotes keep a phrase together). `from:` and `tag:` narrow to one field. */
export function parseQuery(text: string): SmartQuery {
  const q: SmartQuery = { groups: [] };
  for (const [, key, quoted, bare] of text.matchAll(/(?:(from|tag|من|علامة):)?(?:"([^"]*)"|([^\s"]+))/gi)) {
    const value = (quoted ?? bare ?? '').trim();
    if (!value) continue;
    const k = key?.toLowerCase();
    if (k === 'from' || k === 'من') q.from = value; else if (k === 'tag' || k === 'علامة') q.tag = value; else q.groups.push([value]);
  }
  return q;
}

/** "المطالبات" also finds "مطالبات". */
const forms = (word: string) => { const w = normalize(word); return w.startsWith('ال') && w.length > 4 ? [w, w.slice(2)] : [w]; };

/** 0 = no match; higher = the words sit in more telling places. */
export function score(r: MailRecord, q: SmartQuery): number {
  const day = r.date.slice(0, 10);
  if (q.after && day < q.after) return 0;
  if (q.before && day > q.before) return 0;
  if (q.topic && r.decision?.topic !== q.topic) return 0;
  if (q.priority && (r.priority ?? r.decision?.priority) !== q.priority) return 0;
  if (q.status && r.status !== q.status) return 0;
  const tags = [...r.tags, ...(r.decision?.labels ?? [])];
  if (q.tag && !tags.some((t) => normalize(t).includes(normalize(q.tag!)))) return 0;
  const from = normalize(`${r.from.name} ${r.from.address}`);
  if (q.from && !from.includes(normalize(q.from))) return 0;
  const places: [string, number][] = [[normalize(r.subject), 5], [from, 4], [normalize(`${tags.join(' ')} ${r.who} ${r.note}`), 4], [normalize(r.preview), 1]];
  let total = 1;
  for (const group of q.groups) {
    const best = Math.max(0, ...group.flatMap(forms).flatMap((w) => places.map(([text, weight]) => (text.includes(w) ? weight : 0))));
    if (!best) return 0;
    total += best;
  }
  return total;
}
