/** Small text helpers that need no browser, used by the composer and by mail the engine sends itself. */
import type { SpamSign } from './types.ts';

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
export const isArabic = (s: string) => /[\u0600-\u06FF]/.test(s);

/** Plain text → paragraphs, each with its own direction so mixed Arabic/English stays readable for the recipient. */
export const textToHtml = (text: string): string =>
  text.split('\n').map((l) => `<div dir="${isArabic(l) ? 'rtl' : 'ltr'}">${esc(l) || '<br>'}</div>`).join('');

/** Why a message was judged spam, or not. */
export const SPAM_SIGNS: Record<SpamSign, { spam: boolean; ar: string; en: string }> = {
  credentials: { spam: true, ar: 'تطلب كلمة مرور أو رمز تحقق أو بيانات حساب', en: 'It asks for a password, a code or account details' },
  payment: { spam: true, ar: 'تضغط لتحويل مبلغ أو تغيير بيانات بنكية', en: 'It pushes for a payment or a change of bank details' },
  impersonation: { spam: true, ar: 'المرسل ينتحل صفة شخص أو جهة معروفة', en: 'The sender pretends to be a known person or organisation' },
  prize: { spam: true, ar: 'تعرض جائزة أو ربحًا أو فرصة غير واقعية', en: 'It offers a prize, a profit or a deal that is too good to be true' },
  link: { spam: true, ar: 'تدفعك إلى رابط أو مرفق مريب', en: 'It pushes a suspicious link or attachment' },
  advertising: { spam: true, ar: 'إعلان جماعي لم تطلبه', en: 'It is mass advertising nobody asked for' },
  personal: { spam: false, ar: 'مراسلة حقيقية موجهة لك بخصوص موضوع محدد', en: 'It is genuine mail written to you about a specific matter' },
  service: { spam: false, ar: 'إشعار أو نشرة من خدمة تتعامل معها', en: 'It is a notice or newsletter from a service you use' },
};
