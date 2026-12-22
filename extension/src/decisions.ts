/** Verdicts are remembered per message so lists can show them; only the verdict is stored, never message text. */
import type { Decision, NextStep, Topic, TriagePriority } from '../../shared/types.ts';
import { t } from './i18n.ts';

const KEEP = 600;
let cache = new Map<string, Decision>();
const key = (accountId: string, folderId: string, id: string) => JSON.stringify([accountId, folderId, id]);

export async function loadDecisions(): Promise<void> {
  const { decisions } = await chrome.storage.local.get<{ decisions?: [string, Decision][] }>('decisions');
  cache = new Map(decisions ?? []);
}
export const decisionFor = (accountId: string, folderId: string, id: string): Decision | undefined => cache.get(key(accountId, folderId, id));
export function rememberDecision(accountId: string, folderId: string, id: string, d: Decision): void {
  const k = key(accountId, folderId, id);
  cache.delete(k);
  cache.set(k, d);
  for (const old of cache.keys()) { if (cache.size <= KEEP) break; cache.delete(old); }
  void chrome.storage.local.set({ decisions: [...cache] });
}

export const priorityNames = (): Record<TriagePriority, string> => ({ urgent: t('عاجل', 'Urgent'), action: t('مطلوب رد', 'Action'), info: t('للعلم', 'Info'), low: t('غير مهم', 'Low') });
export const topicNames = (): Record<Topic, string> => ({
  finance: t('مالية وفواتير', 'Finance'), claims: t('مطالبات تأمين', 'Claims'), patients: t('مرضى ورعاية', 'Patients'), meeting: t('اجتماعات', 'Meetings'), hr: t('موارد بشرية', 'HR'),
  it: t('تقنية', 'IT'), legal: t('عقود وجهات رسمية', 'Legal'), sales: t('عروض وشراكات', 'Sales'), marketing: t('تسويق', 'Marketing'), notice: t('إشعار آلي', 'Notification'), other: t('أخرى', 'Other'),
});
export const nextNames = (): Record<NextStep, string> => ({
  reply: t('اكتب ردًا', 'Write a reply'), approve: t('وافق أو اعتذر', 'Approve or decline'), task: t('نفّذ المطلوب قبل الرد', 'Do the work first'), schedule: t('أكّد الموعد', 'Confirm the date'),
  read: t('اقرأها فقط', 'Just read it'), archive: t('أرشفها', 'Archive it'), junk: t('تعامل معها كبريد مزعج', 'Treat it as junk'),
});
