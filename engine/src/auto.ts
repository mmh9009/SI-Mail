/** Mail the engine sends by itself: which messages may get it, and what it looks like. */
import { addressedAs } from '../../shared/colors.ts';
import { SPAM_SIGNS, textToHtml } from '../../shared/text.ts';
import type { AccountConfig, Address, AutoAction, Automation, DecideSettings, Decision, MailRecord, MessageFull, OutgoingMessage, ReplyRule } from '../../shared/types.ts';

const DAY_MS = 86_400_000;
/** Two programs answering each other must run dry quickly, whatever the rules say. */
const REPLIES_PER_DAY = 3;
const NO_REPLY = /(^|[._+-])(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|bounces?)([._+-]|@)/i;
const FONT = "'IBM Plex Sans Arabic','Segoe UI',Tahoma,Arial,sans-serif";

export const isEmail = (s: string) => /^[^\s@<>,;]+@[^\s@<>,;]+$/.test(s);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Rules the decision model should look for; none while automatic replies are off. */
export const activeRules = (d: DecideSettings): ReplyRule[] => (d.active !== 'off' && d.automation.reply ? d.automation.rules.filter((r) => r.on) : []);

/** The automation, when it is switched on and has something to do. */
export function activeAutomation(d: DecideSettings): (Automation & { since: string }) | undefined {
  const { since } = d.automation;
  return since && d.active !== 'off' && (d.automation.forwardSpam || activeRules(d).length) ? { ...d.automation, since } : undefined;
}

export const ruleFor = (a: Automation, d: Decision): ReplyRule | undefined => (a.reply && d.rule ? a.rules.find((r) => r.on && r.id === d.rule) : undefined);
export const wantsAction = (a: Automation, d: Decision): boolean => (d.spam ? a.forwardSpam : !d.phishing && !!ruleFor(a, d));

/** Mail written by a program (RFC 3834), which must never get an automatic answer. */
export function automaticKind(headers: Iterable<[string, string]>): MessageFull['automatic'] {
  const h = new Map([...headers].map(([k, v]) => [k.toLowerCase(), v.trim().toLowerCase()]));
  if (h.has('x-si-mail-auto')) return 'si-mail';
  const submitted = h.get('auto-submitted');
  return (submitted && !/^no\b/.test(submitted)) || h.has('list-id') || h.has('list-unsubscribe') || h.has('x-autoreply') || h.has('x-autorespond')
    || /^(bulk|list|junk)/.test(h.get('precedence') ?? '') || h.get('return-path') === '<>' || /\b(all|oof|autoreply)\b/.test(h.get('x-auto-response-suppress') ?? '')
    ? 'other' : undefined;
}

export const replyTarget = (m: MessageFull): Address => m.replyTo[0] ?? m.from;

/** Why this message must not be answered automatically, if it must not. */
export function replyBlocked(m: MessageFull, rule: ReplyRule, mine: string[], own: string[], records: MailRecord[], now = Date.now()): AutoAction['why'] {
  const to = replyTarget(m).address;
  if (m.automatic || !isEmail(to) || NO_REPLY.test(to) || NO_REPLY.test(m.from.address)) return 'automatic';
  if (own.some((a) => same(a, to) || same(a, m.from.address))) return 'own';
  // Copied in, or reached through a group: someone else is expected to answer.
  if (!['only', 'to'].includes(addressedAs(m, mine) ?? '')) return 'notTo';
  if (m.answered) return 'answered';
  const recent = records.filter((r) => r.auto?.did === 'replied' && same(r.auto.to ?? '', to) && now - Date.parse(r.auto.at) < DAY_MS);
  // A draft bothers nobody, so only sending is limited.
  return rule.send && (recent.length >= REPLIES_PER_DAY || recent.some((r) => r.auto?.rule === rule.id)) ? 'recent' : undefined;
}

export const forwardBlocked = (m: MessageFull, to: string, own: string[]): AutoAction['why'] =>
  (m.automatic === 'si-mail' ? 'automatic' : same(m.from.address, to) || own.some((a) => same(a, to)) ? 'own' : undefined);

/** A detail the model left open, such as [date], is for a person to fill in. */
export const unfinished = (text: string, notes: string): boolean => [...text.matchAll(/\[[^\]\n]{1,60}\]/g)].some(([x]) => !notes.includes(x));

const page = (html: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body><div style="font-family:${FONT};font-size:16px;line-height:1.75">${html}</div></body></html>`;

/** The original is not quoted: with a forged Reply-To that would deliver a stranger's text under the owner's name. */
export function replyMail(account: AccountConfig, m: MessageFull, body: string): OutgoingMessage {
  const signature = account.signature?.trim();
  return {
    to: [replyTarget(m)], cc: [], bcc: [], subject: /^(re|رد)\s*:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
    html: page(textToHtml(body) + (signature ? `<br><div data-si-sig>${textToHtml(signature)}</div>` : '')), text: signature ? `${body}\n\n${signature}` : body,
    attachments: [], inReplyTo: m.messageId, references: m.messageId ? [...m.references, m.messageId] : m.references,
  };
}

const who = (a: Address) => (a.name ? `${a.name} <${a.address}>` : a.address);

/** Text only, so nothing in the spam can be clicked, loaded or opened by whoever receives it. */
export function forwardMail(m: MessageFull, d: Decision, to: string, body: string): OutgoingMessage {
  const why = d.why && SPAM_SIGNS[d.why].spam ? SPAM_SIGNS[d.why] : undefined;
  const files = m.attachments.filter((a) => !a.inline).map((a) => a.filename);
  const text = [
    `حوّل SI-Mail هذه الرسالة تلقائيًا لأنها صُنّفت بريدًا مزعجًا${why ? `: ${why.ar}` : ''}.`,
    `SI-Mail forwarded this message automatically because it was classified as spam${why ? `: ${why.en}` : ''}.`,
    '', '---------- Forwarded message ----------',
    `From: ${who(m.from)}`, `Date: ${m.date}`, `To: ${m.to.map(who).join(', ')}`, `Subject: ${m.subject}`,
    ...(files.length ? [`Attachments (not included): ${files.join(', ')}`] : []), '', body,
  ].join('\n');
  return { to: [{ name: '', address: to }], cc: [], bcc: [], subject: `Fwd: ${m.subject}`, html: page(textToHtml(text)), text, attachments: [] };
}
