/** Names for what a model or the owner can say about a message. */
import type { NextStep, Topic, TriagePriority } from '../../shared/types.ts';
import { t } from './i18n.ts';

export const priorityNames = (): Record<TriagePriority, string> => ({ urgent: t('عاجل', 'Urgent'), action: t('مطلوب رد', 'Action'), info: t('للعلم', 'Info'), low: t('غير مهم', 'Low') });
export const topicNames = (): Record<Topic, string> => ({
  finance: t('مالية وفواتير', 'Finance'), claims: t('مطالبات تأمين', 'Claims'), patients: t('مرضى ورعاية', 'Patients'), meeting: t('اجتماعات', 'Meetings'), hr: t('موارد بشرية', 'HR'),
  it: t('تقنية', 'IT'), legal: t('عقود وجهات رسمية', 'Legal'), sales: t('عروض وشراكات', 'Sales'), marketing: t('تسويق', 'Marketing'), notice: t('إشعار آلي', 'Notification'), other: t('أخرى', 'Other'),
});
export const nextNames = (): Record<NextStep, string> => ({
  reply: t('اكتب ردًا', 'Write a reply'), approve: t('وافق أو اعتذر', 'Approve or decline'), task: t('نفّذ المطلوب قبل الرد', 'Do the work first'), schedule: t('أكّد الموعد', 'Confirm the date'),
  read: t('اقرأها فقط', 'Just read it'), archive: t('أرشفها', 'Archive it'), junk: t('تعامل معها كبريد مزعج', 'Treat it as junk'),
});
