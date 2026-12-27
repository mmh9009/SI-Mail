import { Archive, Bot, CalendarCheck, CalendarClock, CalendarPlus, Check, HeartPulse, ListChecks, Plus, RefreshCw, Reply, ShieldAlert, ShieldCheck, Tag, ThumbsDown, ThumbsUp, Trash2, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LABEL_COLORS, labelColor } from '../../../shared/colors.ts';
import { SPAM_SIGNS } from '../../../shared/text.ts';
import type { AutoAction, DecideProviderId, DecideView, Decision, MessageFull } from '../../../shared/types.ts';
import { labelStyle, nextNames, priorityNames, topicNames } from '../decisions.ts';
import { shortDate, t } from '../i18n.ts';
import { emailForAi } from '../mail.ts';
import { autoClassify, recordFor, saveRecord, setAutoClassify, useRecords } from '../records.ts';
import { errorText, rpc } from '../rpc.ts';
import { AutomationSettings } from './Automation.tsx';
import { Btn, Field, Spinner } from './ui.tsx';

/** Skimming with J/K should not send every message it passes over. */
const SETTLE_MS = 500;

interface CardProps {
  accountId: string; m: MessageFull; auto: boolean;
  onReply: (notes: string) => void; onTasks: () => void; onEvent: () => void; onArchive?: () => void; onJunk?: () => void;
}
export function DecisionCard({ accountId, m, auto, onReply, onTasks, onEvent, onArchive, onJunk }: CardProps) {
  useRecords();
  const record = recordFor(accountId, m), stored = record?.decision;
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

  const why = d.why && SPAM_SIGNS[d.why].spam === d.spam ? t(SPAM_SIGNS[d.why].ar, SPAM_SIGNS[d.why].en) : '';
  const next = d.phishing || d.spam ? 'junk' : d.next;
  const wantsReply = next === 'reply' || (d.needsReply && !['approve', 'schedule', 'junk'].includes(next ?? ''));
  return <section className={`decide ${d.phishing || d.spam ? 'danger' : d.priority ?? ''}`} aria-label={t('تصنيف الرسالة', 'Message classification')}>
    <div className="row badges"><Zap size={17} />
      {d.priority && <span className={`tag ${d.priority}`}>{priorityNames()[d.priority]}</span>}
      {d.topic && d.topic !== 'other' && <span className="tag">{topicNames()[d.topic]}</span>}
      {d.deadline && <span className="tag action"><CalendarClock size={13} />{t('فيها موعد نهائي', 'Has a deadline')}</span>}
      {d.sensitive && <span className="tag info"><HeartPulse size={13} />{t('بيانات مرضى', 'Patient data')}</span>}
      {d.labels.map((l) => <span className="tag own" key={l} dir="auto" style={labelStyle(l)}><Tag size={13} />{l}</span>)}
      <span className="grow" /><Btn icon={RefreshCw} variant="ghost" busy={busy} title={t('أعد التصنيف', 'Classify again')} onClick={() => void run()} />
    </div>
    {d.phishing && <p className="warn-line"><ShieldAlert size={17} />{t('احتمال احتيال: لا تضغط الروابط ولا ترسل بيانات قبل التأكد من المرسل.', 'Possible fraud: do not open links or send information before checking the sender.')}</p>}
    {d.spam !== undefined && (d.spam ? <p className="spam-line bad"><ShieldAlert size={17} /><span><b>{t('بريد مزعج', 'Spam')}</b>{why && `: ${why}`}</span></p>
      : !d.phishing && <p className="spam-line"><ShieldCheck size={17} /><span><b>{t('ليست بريدًا مزعجًا', 'Not spam')}</b>{why && `: ${why}`}</span></p>)}
    {record?.auto && <p className="spam-line"><Bot size={17} /><span dir="auto">{autoText(record.auto)}</span></p>}
    <div className="row"><span className="muted">{t('المقترح', 'Suggested')}: <b>{next ? nextNames()[next] : t('غير محدد', 'Unclear')}</b></span>
      {next === 'approve' && <><Btn icon={ThumbsUp} onClick={() => onReply(t('موافق', 'Approved'))}>{t('موافق', 'Approve')}</Btn><Btn icon={ThumbsDown} onClick={() => onReply(t('نعتذر، غير موافق', 'Sorry, declined'))}>{t('اعتذار', 'Decline')}</Btn></>}
      {next === 'schedule' && <Btn icon={CalendarCheck} onClick={() => onReply(t('أؤكد الموعد المذكور', 'I confirm the proposed date'))}>{t('أكّد الموعد', 'Confirm date')}</Btn>}
      {next !== 'junk' && (next === 'schedule' || d.deadline || d.topic === 'meeting') && <Btn icon={CalendarPlus} onClick={onEvent}>{t('أضف للتقويم', 'Add to calendar')}</Btn>}
      {(next === 'task' || d.deadline) && <Btn icon={ListChecks} onClick={onTasks}>{t('استخرج المهام', 'List the tasks')}</Btn>}
      {wantsReply && <Btn icon={Reply} onClick={() => onReply('')}>{t('جهّز ردًا', 'Draft a reply')}</Btn>}
      {onArchive && (next === 'archive' || d.priority === 'low') && next !== 'junk' && <Btn icon={Archive} onClick={onArchive}>{t('أرشفة', 'Archive')}</Btn>}
      {onJunk && next === 'junk' && <Btn icon={ShieldAlert} onClick={onJunk}>{t('انقل للمزعج', 'Move to junk')}</Btn>}
    </div>
    {error && <p className="error">{error}</p>}
  </section>;
}

function autoText(a: AutoAction): string {
  const rule = a.when ? ` («${a.when.length > 60 ? `${a.when.slice(0, 60)}…` : a.when}»)` : '', to = a.to ?? '';
  if (a.did === 'replied') return t(`أُرسل رد تلقائي إلى ${to} ${shortDate(a.at)}${rule}`, `Automatic reply sent to ${to} ${shortDate(a.at)}${rule}`);
  if (a.did === 'drafted') return t(`رد تلقائي جاهز في المسودات لتراجعه${rule}`, `An automatic reply is in Drafts for you to review${rule}`);
  if (a.did === 'forwarded') return t(`حُوّلت تلقائيًا إلى ${to} ${shortDate(a.at)}`, `Forwarded automatically to ${to} ${shortDate(a.at)}`);
  if (a.did === 'failed') return t(`تعذّر الإجراء التلقائي، تصرّف يدويًا${rule}: ${a.error ?? ''}`, `The automatic action failed, please handle it yourself${rule}: ${a.error ?? ''}`);
  const why = { automatic: t('المرسل نظام آلي أو قائمة بريدية', 'the sender is a program or a mailing list'), own: t('المرسل أو المستلم أحد حساباتك', 'the sender or recipient is one of your own accounts'), notTo: t('عنوانك ليس في خانة «إلى»', 'your address is not in To'),
    answered: t('رددت عليها بنفسك', 'you already answered it'), recent: t('وصل لهذا المرسل رد تلقائي خلال آخر 24 ساعة', 'this sender got an automatic reply in the last 24 hours') }[a.why ?? 'automatic'];
  return t(`لم يُنفّذ الإجراء التلقائي${rule}: ${why}`, `No automatic action${rule}: ${why}`);
}

const PROVIDERS: { id: DecideProviderId; name: string; keyHint: string; where: string }[] = [
  { id: 'jev', name: 'Jev (TypeSafe)', keyHint: 'API key', where: 'console.typesafe.ai/keys' },
  { id: 'openai', name: 'OpenAI Decisions', keyHint: 'sk-…', where: 'platform.openai.com/api-keys' },
];
const ideas = (): [string, string][] => [
  [t('أكواد مؤقتة', 'One-time codes'), t('رسالة فيها كود تحقق أو رمز دخول مؤقت OTP', 'A message with a verification code or one-time password (OTP)')],
  [t('إعلانات مزعجة', 'Unwanted ads'), t('إعلان أو عرض تسويقي أو نشرة ترويجية لم أطلبها', 'An advert, marketing offer or promotional newsletter I did not ask for')],
  [t('اجتماعات', 'Meetings'), t('دعوة اجتماع أو تحديد موعد أو تعديله أو محضر اجتماع', 'A meeting invitation, setting or changing a date, or minutes')],
];
const SAMPLE = 'From: Sara <sara@example.com>\nSubject: Invoice 1042\n\nPlease approve invoice 1042 by Thursday.';

export function DecideSettingsForm({ onToast, onSaved }: { onToast: (s: string, error?: boolean) => void; onSaved: (v: DecideView) => void }) {
  const [s, setS] = useState<DecideView | null>(null);
  useRecords();
  /** Classify on arrival; undefined until touched, because it is saved apart from the rest */
  const [arrival, setArrival] = useState<boolean>();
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
      if (arrival !== undefined) await setAutoClassify(arrival);
      setS(v); setKeys({}); setArrival(undefined); onSaved(v);
      // A new key can list more models than we could without it.
      if (v.active !== 'off') rpc('decide.models', { provider: v.active }).then((l) => setModels((m) => ({ ...m, [v.active as DecideProviderId]: l })), () => {});
      // One tiny made-up message proves that key and model really work.
      if (v.active !== 'off' && v.hasKey[v.active]) { await rpc('decide.email', { email: SAMPLE }); onToast(t('حُفظت الإعدادات والموديل يعمل', 'Saved, and the model works')); } else onToast(t('حُفظت الإعدادات', 'Saved'));
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  const label = (i: number, patch: Partial<DecideView['labels'][number]>) => setS({ ...s, labels: s.labels.map((l, k) => (k === i ? { ...l, ...patch } : l)) });
  const add = (name: string, when: string) => setS({ ...s, labels: [...s.labels, { name, when, color: LABEL_COLORS.find((c) => !s.labels.some((l, i) => labelColor(l, i) === c)) ?? LABEL_COLORS[0] }] });
  const list = meta ? [...new Set([s.models[meta.id], ...(models[meta.id] ?? [])])] : [];
  return <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <h2>{t('التصنيف الفوري', 'Instant classification')}</h2>
    <p className="muted">{t('موديلات القرارات تجيب باختيارات واحتمالات بدل النصوص، فهي سريعة ورخيصة. تحدد الأهمية والموضوع والعلامات والخطوة المناسبة، وتشرح إن كانت الرسالة مزعجة أو لا. لا تنفّذ شيئًا بنفسها إلا ما تفعّله أنت تحت «إجراءات تلقائية».', 'Decision models answer with choices and probabilities instead of text, so they are fast and cheap. They set priority, topic, labels and a suggested step, and say why a message is or is not spam. They act by themselves only where you switch that on under “Automatic actions”.')}</p>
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
      <label className="check"><input type="checkbox" checked={arrival ?? autoClassify()} onChange={(e) => setArrival(e.target.checked)} /> {t('صنّف كل رسالة جديدة فور وصولها، حتى قبل فتحها', 'Classify every new message as it arrives, even before it is opened')}</label>
      <div className="note warn">{(arrival ?? autoClassify()) ? t('يُرسل نص كل رسالة جديدة في الوارد إلى مزوّد الموديل تلقائيًا، حتى لو لم تفتحها. راجع سياسة شركتك للرسائل التي فيها بيانات مرضى.', 'The text of every new inbox message is sent to the model provider automatically, even if you never open it. Check your company policy for messages with patient data.')
        : s.auto ? t('مع هذا الخيار يُرسل نص كل رسالة تفتحها إلى مزوّد الموديل تلقائيًا. راجع سياسة شركتك للرسائل التي فيها بيانات مرضى.', 'With this on, the text of every message you open is sent to the model provider automatically. Check your company policy for messages with patient data.')
        : t('يُرسل نص الرسالة إلى مزوّد الموديل فقط عند الضغط على «صنّف».', 'Message text is sent to the model provider only when you press “Classify”.')} {meta.id === 'jev' && t('عدم احتفاظ TypeSafe بالبيانات متاح لعملاء المؤسسات فقط، ويُطلب منها مباشرة.', 'TypeSafe offers zero data retention to enterprise customers only, on request.')}</div>
      <h3>{t('تصنيفاتك', 'Your categories')}</h3>
      <p className="muted">{t('اكتب اسم التصنيف ومتى ينطبق، والذكاء الاصطناعي يضعه على الرسائل المناسبة. كل تصنيف يظهر بلونه في القائمة ويصبح فلترًا فوقها، وتقدر تضيف غيره في أي وقت.', 'Name a category and say when it applies; the AI puts it on matching messages. Each one shows in its colour and becomes a filter above the list, and you can add more at any time.')}</p>
      {s.labels.map((l, i) => <div className="row label-row" key={i}>
        <input type="color" aria-label={t('لون التصنيف', 'Category colour')} value={labelColor(l, i)} onChange={(e) => label(i, { color: e.target.value })} />
        <input dir="auto" className="label-name" aria-label={t('اسم التصنيف', 'Category name')} placeholder={t('مثال: بوبا', 'e.g. Bupa')} value={l.name} maxLength={40} onChange={(e) => label(i, { name: e.target.value })} />
        <input className="grow" dir="auto" aria-label={t('متى ينطبق', 'When it applies')} placeholder={t('مثال: أي رسالة من شركة بوبا أو عن مطالباتها', 'e.g. anything from Bupa or about its claims')} value={l.when} maxLength={300} onChange={(e) => label(i, { when: e.target.value })} />
        <Btn icon={Trash2} variant="ghost" title={t('حذف التصنيف', 'Delete category')} onClick={() => setS({ ...s, labels: s.labels.filter((_, k) => k !== i) })} /></div>)}
      {s.labels.length < 20 && <div className="row wrap"><Btn icon={Plus} onClick={() => add('', '')}>{t('إضافة تصنيف', 'Add category')}</Btn>
        {ideas().filter(([name]) => !s.labels.some((l) => l.name === name)).map(([name, when]) => <Btn key={name} icon={Plus} variant="ghost" onClick={() => add(name, when)}>{name}</Btn>)}</div>}
      {!!s.labels.length && <p className="muted small">{t('لتطبيق تصنيف جديد على الرسائل القديمة: «التصنيفات والبحث» ثم «صنّف رسائل الوارد القديمة».', 'To apply a new category to older mail: “Organise and search”, then “Classify older inbox mail”.')}</p>}
      <AutomationSettings value={s.automation} onChange={(automation) => setS({ ...s, automation })} />
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    <div><Btn type="submit" variant="primary" icon={Check} busy={busy}>{s.active === 'off' ? t('حفظ', 'Save') : t('حفظ واختبار', 'Save and test')}</Btn></div>
  </form>;
}
