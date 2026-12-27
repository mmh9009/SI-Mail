/** Names for what a model or the owner can say about a message. */
import { labelRules } from '../../shared/colors.ts';
import type { ColorKind, MailLabel, NextStep, Topic, TriagePriority } from '../../shared/types.ts';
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
export const colorNames = (): Record<ColorKind, [name: string, hint?: string]> => ({
  fraud: [t('مزعجة أو احتيال', 'Spam or fraud'), t('حسب تصنيف الذكاء الاصطناعي', 'As judged by the AI')],
  only: [t('لي وحدي', 'Only to me'), t('أنا المستلم الوحيد', 'I am the only recipient')],
  to: [t('إلى (To)', 'To me'), t('عنواني في خانة «إلى»', 'My address is in To')],
  cc: [t('نسخة (CC)', 'Copied (CC)'), t('عنواني في خانة «نسخة» فقط', 'My address is only in CC')],
  none: [t('عبر مجموعة', 'Through a group'), t('عنواني ليس في «إلى» ولا «نسخة»: قائمة بريدية أو نسخة مخفية', 'My address is in neither To nor CC: a mailing list or Bcc')],
  urgent: [t('عاجلة', 'Urgent'), t('حسب تصنيفك أو تصنيف الذكاء الاصطناعي', 'As set by you or judged by the AI')],
  late: [t('ردّي متأخر', 'My reply is late'), t('تنتظر ردًا منذ أكثر من يومين', 'Waiting for an answer for over two days')],
  deadline: [t('فيها موعد نهائي', 'Has a deadline'), t('حسب تصنيف الذكاء الاصطناعي', 'As judged by the AI')],
  external: [t('من خارج الشركة', 'From outside'), t('دومين المرسل مختلف عن دومينك', 'The sender has a different domain from yours')],
  files: [t('فيها مرفقات', 'Has attachments')],
  auto: [t('رُدّ عليها آليًا', 'Answered automatically')],
  from: [t('من مرسل معيّن', 'From a certain sender')],
  subject: [t('كلمة في الموضوع', 'Word in the subject')],
  label: [t('تصنيف', 'Category')],
});

let labelTints = new Map<string, string>();
export const setLabelTints = (labels: MailLabel[]): void => { labelTints = new Map(labelRules(labels).map((c) => [c.value!, c.color])); };
/** Style of a label's badge, in the colour the owner gave it. */
export const labelStyle = (name: string): React.CSSProperties | undefined => {
  const c = labelTints.get(name);
  return c ? { background: `color-mix(in srgb, ${c} 16%, transparent)`, color: `color-mix(in srgb, ${c} 62%, var(--ink))` } : undefined;
};
