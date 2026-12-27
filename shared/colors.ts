/** Who a message is addressed to, and the owner's colour rules for the message list. */
import type { AccountConfig, Address, ColorKind, ColorRule, MailLabel, MailRecord, MessageSummary } from './types.ts';
import { normalize } from './search.ts';

const DAY_MS = 86_400_000;
export const LATE_DAYS = 2;

export const myAddresses = (a: Pick<AccountConfig, 'email' | 'aliases'>): string[] => [a.email, ...(a.aliases ?? [])].map((x) => x.toLowerCase());

/** Undefined when the server gave no usable addresses. 'none' = a mailing list, a group address or Bcc. */
export function addressedAs(m: { to: Address[]; cc?: Address[] }, mine: string[]): 'only' | 'to' | 'cc' | 'none' | undefined {
  const has = (list: Address[]) => list.some((a) => mine.includes(a.address.toLowerCase()));
  if (has(m.to)) return m.to.length === 1 && !m.cc?.length ? 'only' : 'to';
  if (has(m.cc ?? [])) return 'cc';
  return [...m.to, ...(m.cc ?? [])].some((a) => a.address.includes('@')) ? 'none' : undefined;
}

/** First match colours the row, so the order matters. */
export const defaultColors = (): ColorRule[] => ([
  ['fraud', '#d92d20', true], ['only', '#0e9384', false], ['to', '#2e6be6', true], ['cc', '#8e4ec6', true], ['none', '#7a8594', true],
  ['urgent', '#e8590c', true], ['late', '#d99a00', true], ['deadline', '#c2255c', false], ['external', '#5c7c0f', false], ['files', '#1098ad', false], ['auto', '#2b8a3e', false],
] as [ColorKind, string, boolean][]).map(([kind, color, on]) => ({ id: kind, kind, color, on }));

export const LABEL_COLORS = ['#12805c', '#c2410c', '#6d3fc4', '#0b7285', '#b0256b', '#8a6d00', '#3b5bdb', '#a61e4d'];
export const labelColor = (l: MailLabel, i: number): string => l.color ?? LABEL_COLORS[i % LABEL_COLORS.length]!;
/** Every label is also a colour and a filter of the list, without setting anything up. */
export const labelRules = (labels: MailLabel[]): ColorRule[] => labels.map((l, i) => ({ id: `label:${l.name}`, kind: 'label', value: l.name, color: labelColor(l, i), on: true }));

export function colorsOf(rules: ColorRule[], m: MessageSummary, mine: string[], r?: MailRecord, now = Date.now()): ColorRule[] {
  const how = addressedAs(m, mine), d = r?.decision, domain = (s: string) => s.toLowerCase().split('@')[1] ?? '';
  const has = (text: string, words = '') => words.split(/[,،\n]/).map((w) => normalize(w.trim())).filter(Boolean).some((w) => normalize(text).includes(w));
  const test: Record<ColorKind, (c: ColorRule) => boolean> = {
    fraud: () => !!(d?.phishing || d?.spam),
    only: () => how === 'only', to: () => how === 'only' || how === 'to', cc: () => how === 'cc', none: () => how === 'none',
    urgent: () => (r?.priority ?? d?.priority) === 'urgent',
    late: () => !!d?.needsReply && !m.answered && r?.status !== 'done' && now - Date.parse(m.date) > LATE_DAYS * DAY_MS,
    deadline: () => !!d?.deadline,
    external: () => !!domain(m.from.address) && !mine.some((a) => domain(a) === domain(m.from.address)),
    files: () => m.hasAttachments,
    auto: () => r?.auto?.did === 'replied' || r?.auto?.did === 'drafted',
    from: (c) => has(`${m.from.name} ${m.from.address}`, c.value),
    subject: (c) => has(m.subject, c.value),
    label: (c) => !!d?.labels.includes(c.value ?? '') || !!r?.tags.includes(c.value ?? ''),
  };
  return rules.filter((c) => c.on && test[c.kind]?.(c));
}
