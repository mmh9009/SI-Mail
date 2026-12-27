/** What the app may do by itself once a message is classified: forward spam, and answer by the owner's rules. */
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Automation, ReplyRule } from '../../../shared/types.ts';
import { t } from '../i18n.ts';
import { rpc } from '../rpc.ts';
import { Btn, Field } from './ui.tsx';

export function AutomationSettings({ value: a, onChange }: { value: Automation; onChange: (a: Automation) => void }) {
  const [canWrite, setCanWrite] = useState(true);
  useEffect(() => { rpc('ai.settings').then((s) => setCanWrite(s.hasKey[s.active]), () => {}); }, []);
  const rule = (id: string, patch: Partial<ReplyRule>) => onChange({ ...a, rules: a.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const add = () => onChange({ ...a, rules: [...a.rules, { id: crypto.randomUUID(), on: true, when: '', reply: '', rewrite: true, send: true }] });
  return <section className="automation">
    <h3>{t('إجراءات تلقائية', 'Automatic actions')}</h3>
    <p className="muted">{t('تعمل على الرسائل الجديدة في الوارد لكل حساباتك، من لحظة الحفظ وطالما المتصفح مفتوح.', 'They apply to new inbox mail in all your accounts, from the moment you save and while the browser is running.')}</p>
    <label className="check"><input type="checkbox" checked={a.forwardSpam} onChange={(e) => onChange({ ...a, forwardSpam: e.target.checked })} /> {t('حوّل البريد المزعج تلقائيًا إلى عنوان محدد', 'Forward spam automatically to one address')}</label>
    {a.forwardSpam && <Field label={t('حوّل المزعج إلى', 'Forward spam to')} hint={t('يصل النص فقط مع سبب التصنيف، بدون المرفقات أو روابط قابلة للضغط. تبقى الرسالة الأصلية في الوارد.', 'Only the text is sent, with the reason, without attachments or clickable links. The original stays in the inbox.')}>
      <input type="email" required dir="ltr" value={a.forwardTo} placeholder="security@company.com" onChange={(e) => onChange({ ...a, forwardTo: e.target.value })} /></Field>}
    <label className="check"><input type="checkbox" checked={a.reply} onChange={(e) => { if (e.target.checked && !a.rules.length) onChange({ ...a, reply: true, rules: [{ id: crypto.randomUUID(), on: true, when: '', reply: '', rewrite: true, send: true }] }); else onChange({ ...a, reply: e.target.checked }); }} /> {t('رُدّ تلقائيًا حسب القواعد', 'Reply automatically by rules')}</label>
    {a.reply && <>
      <p className="muted">{t('اكتب الحالة والرد المناسب لها. يُرسل رد واحد فقط، وعندما تنطبق الحالة بوضوح وعنوانك في خانة «إلى».', 'Describe a situation and its answer. One reply is sent, only when the situation clearly fits and your address is in To.')}</p>
      {a.rules.map((r, i) => <fieldset className="rule card" key={r.id}>
        <legend className="row"><label className="check"><input type="checkbox" checked={r.on} onChange={(e) => rule(r.id, { on: e.target.checked })} /> {t(`قاعدة ${i + 1}`, `Rule ${i + 1}`)}</label></legend>
        <Btn icon={Trash2} variant="ghost" className="rule-del" title={t('حذف القاعدة', 'Delete rule')} onClick={() => onChange({ ...a, rules: a.rules.filter((x) => x.id !== r.id) })} />
        <Field label={t('لو الرسالة…', 'If the message…')}><input dir="auto" required={r.on} maxLength={500} value={r.when} placeholder={t('مثال: يطلب خدمة جديدة أو عرض سعر', 'e.g. asks for a new service or a quotation')} onChange={(e) => rule(r.id, { when: e.target.value })} /></Field>
        <Field label={t('رُدّ بـ…', 'Reply with…')}><textarea dir="auto" rows={3} required={r.on} maxLength={3000} value={r.reply} placeholder={t('مثال: اشكره وقوله إن طلبه وصل وفريق المبيعات هيتواصل معاه', 'e.g. thank them, say the request arrived and the sales team will get in touch')} onChange={(e) => rule(r.id, { reply: e.target.value })} /></Field>
        <div className="grid">
          <Field label={t('الصياغة', 'Wording')}><select value={r.rewrite ? 'ai' : 'exact'} onChange={(e) => rule(r.id, { rewrite: e.target.value === 'ai' })}><option value="ai">{t('الذكاء الاصطناعي يصيغ الرد', 'AI words the reply')}</option><option value="exact">{t('أرسل النص كما كتبته', 'Send my text as written')}</option></select></Field>
          <Field label={t('التنفيذ', 'Action')}><select value={r.send ? 'send' : 'draft'} onChange={(e) => rule(r.id, { send: e.target.value === 'send' })}><option value="send">{t('أرسل فورًا', 'Send at once')}</option><option value="draft">{t('احفظه مسودة لأراجعه', 'Save as a draft for me')}</option></select></Field>
        </div>
      </fieldset>)}
      {a.rules.length < 20 && <Btn icon={Plus} onClick={add}>{t('إضافة قاعدة', 'Add rule')}</Btn>}
      {!canWrite && a.rules.some((r) => r.on && r.rewrite) && <div className="note warn">{t('صياغة الرد تحتاج مفتاح موديل كتابة. أضفه من تبويب «الذكاء الاصطناعي»، أو اختر «أرسل النص كما كتبته».', 'Wording a reply needs a writing model key. Add it in the AI tab, or choose “Send my text as written”.')}</div>}
      <p className="muted small">{t('لا يُرد على البريد المزعج أو الأنظمة الآلية والقوائم البريدية، ولا يتكرر رد القاعدة لنفس المرسل خلال 24 ساعة. لو احتاج الرد معلومة ناقصة يُحفظ مسودة بدل إرساله.', 'Spam, automated senders and mailing lists are never answered, and a rule answers the same sender once in 24 hours. A reply with a missing detail is kept as a draft instead.')}</p>
    </>}
    {(a.forwardSpam || a.reply) && <div className="note warn">{t('مع هذه الإجراءات يُرسل نص كل رسالة جديدة في الوارد إلى مزوّد الموديل تلقائيًا، حتى لو لم تفتحها.', 'With these on, the text of every new inbox message is sent to the model provider automatically, even if you never open it.')}</div>}
  </section>;
}
