/** The app's copy of what the engine remembers, so lists and messages can show it without asking again. */
import { useSyncExternalStore } from 'react';
import { recordKey } from '../../shared/search.ts';
import type { MailRecord, MessageSummary, RecordPatch, TicketStatus } from '../../shared/types.ts';
import { t } from './i18n.ts';
import { rpc } from './rpc.ts';

const cache = new Map<string, MailRecord>();
let version = 0, auto = false;
const listeners = new Set<() => void>();
const changed = () => { version++; listeners.forEach((f) => f()); };

/** Re-renders the caller whenever anything remembered changes. */
export const useRecords = (): number => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => version);
export const recordFor = (accountId: string, m: { messageId?: string; folderId: string; id: string }): MailRecord | undefined => cache.get(recordKey(accountId, m));
export const recordsOf = (accountId: string): MailRecord[] => [...cache.values()].filter((r) => r.accountId === accountId);
export const autoClassify = (): boolean => auto;

export function takeRecords(records?: Record<string, MailRecord>): void {
  const list = Object.values(records ?? {});
  if (!list.length) return;
  for (const r of list) cache.set(r.key, r);
  changed();
}

export async function loadRecords(accountId: string): Promise<void> {
  const res = await rpc('records.list', { accountId });
  for (const r of recordsOf(accountId)) cache.delete(r.key);
  for (const r of res.records) cache.set(r.key, r);
  auto = res.auto;
  changed();
}

export async function setAutoClassify(on: boolean): Promise<void> {
  await rpc('records.auto', { on });
  auto = on;
  changed();
}

/** Only the list fields go to the engine, never the body of an open message. */
export async function saveRecord(accountId: string, m: MessageSummary, patch: RecordPatch): Promise<void> {
  const { id, folderId, messageId, subject, from, to, date, preview, seen, flagged, answered, hasAttachments } = m;
  const r = await rpc('records.update', { accountId, patch, message: { id, folderId, messageId, subject, from, to: to.slice(0, 1), date, preview: preview.slice(0, 200), seen, flagged, answered, hasAttachments } });
  cache.set(r.key, r);
  changed();
}

export const statusNames = (): Record<TicketStatus, string> => ({ todo: t('لم يبدأ', 'To do'), doing: t('شغال عليه', 'In progress'), waiting: t('بانتظار رد', 'Waiting'), done: t('منتهي', 'Done') });
