import { Archive, CalendarCheck, CalendarClock, Check, HeartPulse, ListChecks, Plus, RefreshCw, Reply, ShieldAlert, Tag, ThumbsDown, ThumbsUp, Trash2, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DecideProviderId, DecideView, Decision, MessageFull } from '../../../shared/types.ts';
import { nextNames, priorityNames, topicNames } from '../decisions.ts';
import { t } from '../i18n.ts';
import { emailForAi } from '../mail.ts';
import { recordFor, saveRecord, useRecords } from '../records.ts';
import { errorText, rpc } from '../rpc.ts';
import { Btn, Field, Spinner } from './ui.tsx';

/** Skimming with J/K should not send every message it passes over. */
const SETTLE_MS = 500;

interface CardProps {
  accountId: string; m: MessageFull; auto: boolean;
  onReply: (notes: string) => void; onTasks: () => void; onArchive?: () => void; onJunk?: () => void;
}
export function DecisionCard({ accountId, m, auto, onReply, onTasks, onArchive, onJunk }: CardProps) {
  useRecords();
  const stored = recordFor(accountId, m)?.decision;
  const [fresh, setD] = useState<Decision>();
  const d = fresh ?? stored;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (live: () => boolean = () => true) => {
    setBusy(true); setError('');
    try {
      const x = await rpc('decide.email', { email: emailForAi(m) });
      await saveRecord(accountId, m, { decision: x });
      if (live()) setD(x);
    } catch (e) { if (live()) setError(errorText(e)); }
    if (live()) setBusy(false);
  };
  useEffect(() => {
    if (d || !auto) return;
    let live = true;
    const id = setTimeout(() => void run(() => live), SETTLE_MS);
    return () => { live = false; clearTimeout(id); };
  }, []);

  if (!d) return <section className="decide idle"><Zap size={17} />
    {busy || (auto && !error) ? <span className="grow muted" role="status">{t('جاري التصنيف…', 'Classifying…')}</span> : <span className="grow">{error ? <span className="error">{error}</span> : t('لم تُصنّف هذه الرسالة بعد', 'Not classified yet')}</span>}
    {!busy && (!auto || error) && <Btn icon={Zap} onClick={() => void run()}>{t('صنّف', 'Classify')}</Btn>}
  </section>;

  const next = d.phishing ? 'junk' : d.next;
  const wantsReply = next === 'reply' || (d.needsReply && !['approve', 'schedule', 'junk'].includes(next ?? ''));
  return <section className={`decide ${d.phishing ? 'danger' : d.priority ?? ''}`} aria-label={t('تصنيف الرسالة', 'Message classification')}>
    <div className="row badges"><Zap size={17} />
      {d.priority && <span className={`tag ${d.priority}`}>{priorityNames()[d.priority]}</span>}
      {d.topic && d.topic !== 'other' && <span className="tag">{topicNames()[d.topic]}</span>}
      {d.deadline && <span className="tag action"><CalendarClock size={13} />{t('فيها موعد نهائي', 'Has a deadline')}</span>}
      {d.sensitive && <span className="tag info"><HeartPulse size={13} />{t('بيانات مرضى', 'Patient data')}</span>}
      {d.labels.map((l) => <span className="tag own" key={l} dir="auto"><Tag size={13} />{l}</span>)}
      <span className="grow" /><Btn icon={RefreshCw} variant="ghost" busy={busy} title={t('أعد التصنيف', 'Classify again')} onClick={() => void run()} />
    </div>
    {d.phishing && <p className="warn-line"><ShieldAlert size={17} />{t('احتمال احتيال: لا تضغط الروابط ولا ترسل بيانات قبل التأكد من المرسل.', 'Possible fraud: do not open links or send information before checking the sender.')}</p>}
    <div className="row"><span className="muted">{t('المقترح', 'Suggested')}: <b>{next ? nextNames()[next] : t('غير محدد', 'Unclear')}</b></span>
      {next === 'approve' && <><Btn icon={ThumbsUp} onClick={() => onReply(t('موافق', 'Approved'))}>{t('موافق', 'Approve')}</Btn><Btn icon={ThumbsDown} onClick={() => onReply(t('نعتذر، غير موافق', 'Sorry, declined'))}>{t('اعتذار', 'Decline')}</Btn></>}
      {next === 'schedule' && <Btn icon={CalendarCheck} onClick={() => onReply(t('أؤكد الموعد المذكور', 'I confirm the proposed date'))}>{t('أكّد الموعد', 'Confirm date')}</Btn>}
      {(next === 'task' || d.deadline) && <Btn icon={ListChecks} onClick={onTasks}>{t('استخرج المهام', 'List the tasks')}</Btn>}
      {wantsReply && <Btn icon={Reply} onClick={() => onReply('')}>{t('جهّز ردًا', 'Draft a reply')}</Btn>}
      {onArchive && (next === 'archive' || d.priority === 'low') && next !== 'junk' && <Btn icon={Archive} onClick={onArchive}>{t('أرشفة', 'Archive')}</Btn>}
      {onJunk && next === 'junk' && <Btn icon={ShieldAlert} onClick={onJunk}>{t('انقل للمزعج', 'Move to junk')}</Btn>}
    </div>
    {error && <p className="error">{error}</p>}
  </section>;
}

const PROVIDERS: { id: DecideProviderId; name: string; keyHint: string; where: string }[] = [
  { id: 'jev', name: 'Jev (TypeSafe)', keyHint: 'API key', where: 'console.typesafe.ai/keys' },
  { id: 'openai', name: 'OpenAI Decisions', keyHint: 'sk-…', where: 'platform.openai.com/api-keys' },
];
const SAMPLE = 'From: Sara <sara@example.com>\nSubject: Invoice 1042\n\nPlease approve invoice 1042 by Thursday.';

export function DecideSettingsForm({ onToast, onSaved }: { onToast: (s: string, error?: boolean) => void; onSaved: (v: DecideView) => void }) {
  const [s, setS] = useState<DecideView | null>(null);
  const [keys, setKeys] = useState<Partial<Record<DecideProviderId, string>>>({});
  const [models, setModels] = useState<Partial<Record<DecideProviderId, string[]>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { rpc('decide.settings').then(setS).catch((e) => setError(errorText(e))); }, []);
  const active = s?.active;
  useEffect(() => {
    if (!active || active === 'off' || models[active]) return;
    rpc('decide.models', { provider: active }).then((l) => setModels((m) => ({ ...m, [active]: l })), () => { /* the saved model name still works */ });
  }, [active]);
  if (!s) return error ? <p className="error">{error}</p> : <Spinner />;
  const meta = PROVIDERS.find((p) => p.id === s.active);
  const save = async (k = keys) => {
    setBusy(true); setError('');
    const { hasKey: _, ...settings } = s;
    try {
      const v = await rpc('decide.save', { settings, keys: k });
      setS(v); setKeys({}); onSaved(v);
      // A new key can list more models than we could without it.
      if (v.active !== 'off') rpc('decide.models', { provider: v.active }).then((l) => setModels((m) => ({ ...m, [v.active as DecideProviderId]: l })), () => {});
      // One tiny made-up message proves that key and model really work.
      if (v.active !== 'off' && v.hasKey[v.active]) { await rpc('decide.email', { email: SAMPLE }); onToast(t('حُفظت الإعدادات والموديل يعمل', 'Saved, and the model works')); } else onToast(t('حُفظت الإعدادات', 'Saved'));
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  const label = (i: number, patch: Partial<DecideView['labels'][number]>) => setS({ ...s, labels: s.labels.map((l, k) => (k === i ? { ...l, ...patch } : l)) });
  const list = meta ? [...new Set([s.models[meta.id], ...(models[meta.id] ?? [])])] : [];
  return <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <h2>{t('التصنيف الفوري', 'Instant classification')}</h2>
    <p className="muted">{t('موديلات القرارات تجيب باختيارات واحتمالات بدل النصوص، فهي سريعة ورخيصة. تحدد الأهمية والموضوع والعلامات والخطوة المناسبة، ولا تنفّذ شيئًا بنفسها.', 'Decision models answer with choices and probabilities instead of text, so they are fast and cheap. They set priority, topic, labels and a suggested step, and never act by themselves.')}</p>
    <div className="seg" role="radiogroup">
      <button type="button" role="radio" aria-checked={s.active === 'off'} className={s.active === 'off' ? 'on' : ''} onClick={() => setS({ ...s, active: 'off' })}>{t('متوقف', 'Off')}</button>
      {PROVIDERS.map((x) => <button type="button" role="radio" aria-checked={s.active === x.id} key={x.id} className={s.active === x.id ? 'on' : ''} onClick={() => { setError(''); setS({ ...s, active: x.id }); }}><Zap size={16} />{x.name}{s.hasKey[x.id] && <Check size={14} />}</button>)}
    </div>
    {meta && <>
      <div className="grid">
        <Field label={t(`مفتاح ${meta.name}`, `${meta.name} key`)} hint={s.hasKey[meta.id] ? t('فيه مفتاح محفوظ. اكتب مفتاحًا جديدًا لاستبداله.', 'A key is saved. Type a new one to replace it.') : <>{t('أنشئه من', 'Create it at')} <bdi>{meta.where}</bdi></>}>
          <div className="row"><input className="grow" type="password" dir="ltr" autoComplete="off" value={keys[meta.id] ?? ''} placeholder={s.hasKey[meta.id] ? '••••••••••••' : meta.keyHint} onChange={(e) => setKeys({ ...keys, [meta.id]: e.target.value || undefined })} />
            {s.hasKey[meta.id] && <Btn icon={Trash2} variant="ghost" title={t('حذف المفتاح', 'Delete key')} onClick={() => void save({ [meta.id]: '' })} />}</div></Field>
        <Field label={t('الموديل', 'Model')}><select dir="ltr" value={s.models[meta.id]} onChange={(e) => setS({ ...s, models: { ...s.models, [meta.id]: e.target.value } })}>{list.map((m) => <option key={m}>{m}</option>)}</select></Field>
      </div>
      <label className="check"><input type="checkbox" checked={s.auto} onChange={(e) => setS({ ...s, auto: e.target.checked })} /> {t('صنّف كل رسالة بمجرد فتحها', 'Classify every message as soon as it opens')}</label>
      <div className="note warn">{s.auto ? t('مع هذا الخيار يُرسل نص كل رسالة تفتحها إلى مزوّد الموديل تلقائيًا. راجع سياسة شركتك للرسائل التي فيها بيانات مرضى.', 'With this on, the text of every message you open is sent to the model provider automatically. Check your company policy for messages with patient data.')
        : t('يُرسل نص الرسالة إلى مزوّد الموديل فقط عند الضغط على «صنّف».', 'Message text is sent to the model provider only when you press “Classify”.')} {meta.id === 'jev' && t('عدم احتفاظ TypeSafe بالبيانات متاح لعملاء المؤسسات فقط، ويُطلب منها مباشرة.', 'TypeSafe offers zero data retention to enterprise customers only, on request.')}</div>
      <h3>{t('علاماتك الخاصة', 'Your own labels')}</h3>
      <p className="muted">{t('اكتب اسم العلامة ومتى تنطبق، والموديل يضعها على الرسائل المناسبة داخل التطبيق.', 'Name a label and say when it applies; the model puts it on matching messages inside the app.')}</p>
      {s.labels.map((l, i) => <div className="row label-row" key={i}>
        <input dir="auto" aria-label={t('اسم العلامة', 'Label name')} placeholder={t('مثال: بوبا', 'e.g. Bupa')} value={l.name} maxLength={40} onChange={(e) => label(i, { name: e.target.value })} />
        <input className="grow" dir="auto" aria-label={t('متى تنطبق', 'When it applies')} placeholder={t('مثال: أي رسالة من شركة بوبا أو عن مطالباتها', 'e.g. anything from Bupa or about its claims')} value={l.when} maxLength={300} onChange={(e) => label(i, { when: e.target.value })} />
        <Btn icon={Trash2} variant="ghost" title={t('حذف العلامة', 'Delete label')} onClick={() => setS({ ...s, labels: s.labels.filter((_, k) => k !== i) })} /></div>)}
      {s.labels.length < 20 && <Btn icon={Plus} onClick={() => setS({ ...s, labels: [...s.labels, { name: '', when: '' }] })}>{t('إضافة علامة', 'Add label')}</Btn>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    <div><Btn type="submit" variant="primary" icon={Check} busy={busy}>{s.active === 'off' ? t('حفظ', 'Save') : t('حفظ واختبار', 'Save and test')}</Btn></div>
  </form>;
}
