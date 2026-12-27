import { ArrowRight, Bot, Check, KeyRound, Languages, Mail, Palette, Pencil, Plus, LogIn, SlidersHorizontal, PenLine, Trash2, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AccountConfig, AiProviderId, AiSettingsView, DecideView, OAuthId, Security, ServerEndpoint, UpdateStatus } from '../../../shared/types.ts';
import { chime } from '../chime.ts';
import { prefs, savePrefs, t, type Prefs } from '../i18n.ts';
import { errorText, rpc, type RpcError } from '../rpc.ts';
import { ColorSettings } from './Colors.tsx';
import { DecideSettingsForm } from './Decide.tsx';
import { UpdateSettings } from './Update.tsx';
import { Btn, Field, Spinner } from './ui.tsx';

export type SettingsTab = 'accounts' | 'ai' | 'decide' | 'colors' | 'general';
interface Props { tab: SettingsTab; accounts: AccountConfig[]; onAccounts: () => Promise<void>; onClose: () => void; onPrefs: () => void; onToast: (s: string, error?: boolean) => void; onDecide: (v: DecideView) => void; onUpdateCheck: () => Promise<UpdateStatus>; composing: boolean }

export function Settings(p: Props) {
  const [tab, setTab] = useState(p.tab);
  const tabs = [['accounts', Mail, t('الحسابات', 'Accounts')], ['ai', Bot, t('الذكاء الاصطناعي', 'AI')], ['decide', Zap, t('التصنيف الفوري', 'Classification')], ['colors', Palette, t('ألوان القائمة', 'List colours')], ['general', SlidersHorizontal, t('عام', 'General')]] as const;
  return (
    <main className="settings">
      <nav>
        <div className="brand"><img src="/logo.svg" width={34} height={34} alt="" /><b>SI-Mail</b></div>
        <Btn icon={ArrowRight} variant="ghost" className="back" onClick={p.onClose} disabled={!p.accounts.length}>{t('رجوع للبريد', 'Back to mail')}</Btn>
        {tabs.map(([id, Icon, name]) => <button key={id} className={`nav ${tab === id ? 'on' : ''}`} onClick={() => setTab(id)}><Icon size={18} />{name}</button>)}
      </nav>
      <div className="pane">{tab === 'accounts' ? <Accounts {...p} /> : tab === 'ai' ? <Ai {...p} /> : tab === 'decide' ? <DecideSettingsForm onToast={p.onToast} onSaved={p.onDecide} /> : tab === 'colors' ? <ColorSettings onPrefs={p.onPrefs} /> : <General {...p} />}</div>
    </main>
  );
}

/** Neutral letter tile; third-party logos are not ours to ship. */
const Mono = ({ s }: { s: string }) => <span className="mono" aria-hidden style={{ '--h': [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 40) } as React.CSSProperties}>{s[0]!.toUpperCase()}</span>;

// ---------- Accounts ----------
type Preset = { id: string; name: string; type: 'imap' | 'ews'; domains?: RegExp; oauth?: OAuthId; imap?: ServerEndpoint; smtp?: ServerEndpoint; hint?: () => string };
const ep = (host: string, port: number, security: Security): ServerEndpoint => ({ host, port, security });
const appPassword = () => t('محتاج «كلمة مرور للتطبيقات» من إعدادات أمان حسابك، كلمة المرور العادية مرفوضة.', 'Needs an app password from your account security settings; the normal password is refused.');
const PRESETS: Preset[] = [
  { id: 'ews', name: 'Exchange', type: 'ews' },
  { id: 'imap', name: 'IMAP / SMTP', type: 'imap' },
  { id: 'gmail', name: 'Gmail', type: 'imap', oauth: 'google', domains: /@(gmail|googlemail)\.com$/i, imap: ep('imap.gmail.com', 993, 'tls'), smtp: ep('smtp.gmail.com', 465, 'tls'), hint: appPassword },
  { id: 'outlook', name: 'Hotmail / Outlook', type: 'imap', domains: /@(hotmail|outlook|live|msn)\./i, oauth: 'microsoft' },
  { id: 'yahoo', name: 'Yahoo', type: 'imap', domains: /@yahoo\./i, imap: ep('imap.mail.yahoo.com', 993, 'tls'), smtp: ep('smtp.mail.yahoo.com', 465, 'tls'), hint: appPassword },
  { id: 'icloud', name: 'iCloud', type: 'imap', domains: /@(icloud|me|mac)\.com$/i, imap: ep('imap.mail.me.com', 993, 'tls'), smtp: ep('smtp.mail.me.com', 587, 'starttls'), hint: appPassword },
];
const blank = (): AccountConfig => ({ id: '', type: 'ews', name: '', email: '', username: '', ews: { url: '', auth: 'ntlm' }, imap: ep('', 993, 'tls'), smtp: ep('', 465, 'tls') });

function Accounts({ accounts, onAccounts, onToast }: Props) {
  const [edit, setEdit] = useState<AccountConfig | null>(accounts.length ? null : blank());
  const remove = async (a: AccountConfig) => {
    if (!confirm(t(`حذف حساب ${a.email} من التطبيق؟ الرسائل تبقى على السيرفر.`, `Remove ${a.email} from the app? Messages stay on the server.`))) return;
    try { await rpc('accounts.remove', { id: a.id }); await onAccounts(); } catch (e) { onToast(errorText(e), true); }
  };
  const welcome = !accounts.length && <section className="hero">
    <h1>{t('أهلًا بك في SI-Mail', 'Welcome to SI-Mail')}</h1><p>{t('أضف حساب بريدك وابدأ خلال دقيقة.', 'Add your mail account and start in a minute.')}</p>
    <div className="points"><span><PenLine size={17} />{t('يلخّص ويصيغ الردود', 'Summarizes and drafts replies')}</span><span><Languages size={17} />{t('عربي وإنجليزي', 'Arabic and English')}</span><span><KeyRound size={17} />{t('كلمة المرور في خزنة جهازك', 'Password stays in your keychain')}</span></div>
  </section>;
  if (edit) return <>{welcome}<AccountForm key={edit.id} initial={edit} canCancel={!!accounts.length} onCancel={() => setEdit(null)} onDone={async (warning) => { await onAccounts(); setEdit(null); onToast(warning || t('حُفظ الحساب', 'Account saved'), !!warning); }} /></>;
  return <>
    <h2>{t('حسابات البريد', 'Mail accounts')}</h2>
    {accounts.map((a) => <div className="card row" key={a.id}><Mono s={a.email} /><div className="grow"><b dir="ltr">{a.email}</b><div className="muted">{a.type === 'ews' ? 'Exchange' : a.oauth === 'google' ? 'Google' : a.oauth ? 'Microsoft' : 'IMAP / SMTP'} · <bdi>{a.type === 'ews' ? a.ews?.url : a.imap?.host}</bdi></div></div>
      <Btn icon={Pencil} variant="ghost" title={t('تعديل', 'Edit')} onClick={() => setEdit(a)} /><Btn icon={Trash2} variant="ghost" title={t('حذف', 'Remove')} onClick={() => void remove(a)} /></div>)}
    <Btn icon={Plus} variant="primary" onClick={() => setEdit(blank())}>{t('إضافة حساب', 'Add account')}</Btn>
  </>;
}

function AccountForm({ initial, canCancel, onCancel, onDone }: { initial: AccountConfig; canCancel: boolean; onCancel: () => void; onDone: (warning?: string) => Promise<void> }) {
  const [a, setA] = useState<AccountConfig>({ ...blank(), ...initial, imap: initial.imap ?? blank().imap, smtp: initial.smtp ?? blank().smtp, ews: initial.ews ?? blank().ews });
  const [preset, setPreset] = useState(initial.type === 'ews' ? 'ews' : 'imap');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<AccountConfig>) => setA((x) => ({ ...x, ...patch }));
  const choose = (p: Preset) => { setPreset(p.id); set({ type: p.type, ...(p.imap ? { imap: p.imap, smtp: p.smtp } : {}) }); };
  const onEmailBlur = () => {
    const known = PRESETS.find((p) => p.domains?.test(a.email));
    if (known && !initial.id) return choose(known);
    const domain = a.email.split('@')[1];
    if (domain && a.type === 'imap') set({ imap: a.imap!.host ? a.imap : { ...a.imap!, host: `mail.${domain}` }, smtp: a.smtp!.host ? a.smtp : { ...a.smtp!, host: `mail.${domain}` } });
  };
  const [ready, setReady] = useState<Record<OAuthId, boolean> | null>(null);
  const [byPassword, setByPassword] = useState(false);
  const [flow, setFlow] = useState('');
  const flowRef = useRef('');
  flowRef.current = flow;
  useEffect(() => { rpc('engine.info').then((i) => setReady(i.oauth), () => {}); return () => { if (flowRef.current) void rpc('oauth.cancel', { flowId: flowRef.current }).catch(() => {}); }; }, []);
  const chosen = PRESETS.find((p) => p.id === preset);
  const oauth = initial.oauth ?? (initial.id ? undefined : chosen?.oauth);
  // Gmail also accepts an app password; Microsoft accepts nothing but its own sign-in page.
  const signIn = !!initial.oauth || oauth === 'microsoft' || (oauth === 'google' && !!ready?.google && !byPassword);
  const signInNow = async () => {
    setBusy(true); setError('');
    try {
      const { flowId, url } = await rpc('oauth.begin', { provider: oauth!, email: a.email.trim() || undefined });
      setFlow(flowId);
      await chrome.tabs.create({ url });
      const { warning } = await rpc('oauth.finish', { flowId, name: a.name, signature: a.signature });
      setFlow('');
      const tab = await chrome.tabs.getCurrent();
      if (tab?.id) void chrome.tabs.update(tab.id, { active: true });
      await onDone(warning && t(`أُضيف الحساب، لكن اختبار الإرسال فشل: ${warning}`, `Account added, but the sending test failed: ${warning}`));
    } catch (e) { setFlow(''); setBusy(false); if ((e as RpcError).code !== 'cancelled') setError(errorText(e)); else setError(t('لم يكتمل تسجيل الدخول', 'The sign-in was not completed')); }
  };
  const save = async () => {
    if (signIn && !initial.id) return signInNow();
    setBusy(true); setError('');
    const params = { account: a, password: password || undefined };
    try { await rpc('accounts.test', params); await rpc('accounts.save', params); await onDone(); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const hint = signIn ? undefined : chosen?.hint?.();
  const insecure = a.type === 'imap' ? a.imap!.security === 'none' || a.smtp!.security === 'none' : /^http:/i.test(a.ews!.url);
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h2>{initial.id ? t('تعديل الحساب', 'Edit account') : t('إضافة حساب بريد', 'Add a mail account')}</h2>
      {!initial.id && <div className="seg kinds" role="radiogroup">{PRESETS.map((p) => <button type="button" role="radio" aria-checked={preset === p.id} key={p.id} className={preset === p.id ? 'on' : ''} onClick={() => choose(p)}><Mono s={p.name} />{p.name}</button>)}</div>}
      {hint && <div className="note">{hint}</div>}
      <div className="grid">
        <Field label={t('الاسم الظاهر للمستلمين', 'Your name')}><input required dir="auto" value={a.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        {!signIn && <><Field label={t('البريد الإلكتروني', 'Email')}><input required type="email" dir="ltr" value={a.email} onBlur={onEmailBlur} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label={t('اسم المستخدم', 'Username')} hint={a.type === 'ews' ? t('مثل DOMAIN\\user أو البريد نفسه', 'e.g. DOMAIN\\user or the email itself') : t('اتركه فارغًا لاستخدام البريد نفسه', 'Leave empty to use the email')}><input dir="ltr" autoComplete="off" value={a.username} onChange={(e) => set({ username: e.target.value })} /></Field>
        <Field label={t('كلمة المرور', 'Password')} hint={initial.id ? t('اتركها فارغة للإبقاء على المحفوظة', 'Leave empty to keep the saved one') : t('تُحفظ في خزنة النظام (Keychain)، وليس في المتصفح', 'Stored in the system keychain, not in the browser')}><input type="password" dir="ltr" autoComplete="new-password" required={!initial.id} value={password} onChange={(e) => setPassword(e.target.value)} /></Field></>}
      </div>
      {signIn ? <SignInNote provider={oauth!} ready={!ready || ready[oauth!]} waiting={!!flow} /> : a.type === 'ews' ? <div className="grid">
        <Field label={t('سيرفر Exchange', 'Exchange server')} hint={t('اسم السيرفر يكفي، مثل mail.company.com', 'The host name is enough, e.g. mail.company.com')}><input required dir="ltr" value={a.ews!.url} onChange={(e) => set({ ews: { ...a.ews!, url: e.target.value } })} /></Field>
        <Field label={t('طريقة الدخول', 'Sign-in method')}><select value={a.ews!.auth} onChange={(e) => set({ ews: { ...a.ews!, auth: e.target.value as 'ntlm' | 'basic' } })}><option value="ntlm">NTLM ({t('الأكثر شيوعًا', 'most common')})</option><option value="basic">Basic</option></select></Field>
        <Field label={t('الدومين (اختياري)', 'Domain (optional)')}><input dir="ltr" value={a.ews!.domain ?? ''} onChange={(e) => set({ ews: { ...a.ews!, domain: e.target.value } })} /></Field>
      </div> : <>
        <Server label={t('السيرفر الوارد (IMAP)', 'Incoming (IMAP)')} ports={{ tls: 993, starttls: 143, none: 143 }} value={a.imap!} onChange={(imap) => set({ imap })} />
        <Server label={t('السيرفر الصادر (SMTP)', 'Outgoing (SMTP)')} ports={{ tls: 465, starttls: 587, none: 25 }} value={a.smtp!} onChange={(smtp) => set({ smtp })} />
      </>}
      {!!initial.id && <Field label={t('عناوينك الأخرى على نفس الصندوق (اختياري)', 'Your other addresses for this mailbox (optional)')} hint={t('افصل بينها بفاصلة. تُستخدم لمعرفة إن كانت الرسالة موجهة لك في «إلى» أو «نسخة».', 'Separate with commas. Used to tell whether mail is addressed to you in To or CC.')}><input dir="ltr" defaultValue={(a.aliases ?? []).join(', ')} onChange={(e) => set({ aliases: e.target.value.split(/[,،;\s]+/).filter(Boolean) })} /></Field>}
      <Field label={t('التوقيع', 'Signature')}><textarea rows={3} dir="auto" value={a.signature ?? ''} onChange={(e) => set({ signature: e.target.value })} /></Field>
      {!signIn && <label className="check"><input type="checkbox" checked={!!a.allowInvalidCert} onChange={(e) => set({ allowInvalidCert: e.target.checked })} /> {t('قبول شهادة أمان غير موثوقة (لسيرفر داخلي فقط)', 'Accept an untrusted certificate (internal servers only)')}</label>}
      {!signIn && (a.allowInvalidCert || insecure) && <div className="note warn">{t('تنبيه: بهذا الإعداد يمكن لمن على نفس الشبكة اعتراض كلمة المرور. استخدمه على شبكة تثق بها فقط.', 'Warning: with this setting someone on the network could intercept your password. Use it only on a network you trust.')}</div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">{signIn && <Btn variant={initial.id ? undefined : 'primary'} icon={LogIn} busy={busy && !!flow} disabled={busy || !ready?.[oauth!]} onClick={() => void signInNow()}>{flow ? t('في انتظار تسجيل الدخول…', 'Waiting for the sign-in…') : initial.id ? t('تسجيل الدخول من جديد', 'Sign in again') : t(`تسجيل الدخول بحساب ${oauth === 'google' ? 'Google' : 'Microsoft'}`, `Sign in with ${oauth === 'google' ? 'Google' : 'Microsoft'}`)}</Btn>}
        {flow && <Btn onClick={() => void rpc('oauth.cancel', { flowId: flow })}>{t('إيقاف', 'Stop')}</Btn>}
        {!initial.id && oauth === 'google' && ready?.google && !flow && <Btn variant="ghost" onClick={() => setByPassword(!byPassword)}>{byPassword ? t('الدخول من صفحة Google', 'Use the Google sign-in page') : t('استخدام كلمة مرور للتطبيقات', 'Use an app password')}</Btn>}
        {(!signIn || initial.id) && <Btn type="submit" variant="primary" icon={Check} busy={busy && !flow}>{busy ? t('جاري اختبار الاتصال…', 'Testing the connection…') : t('اختبار وحفظ', 'Test and save')}</Btn>}{canCancel && <Btn onClick={onCancel}>{t('إلغاء', 'Cancel')}</Btn>}</div>
    </form>
  );
}

function SignInNote({ provider, ready, waiting }: { provider: OAuthId; ready: boolean; waiting: boolean }) {
  const name = provider === 'google' ? 'Google' : 'Microsoft';
  if (!ready) return <div className="note warn">{t(`الدخول بحساب ${name} يحتاج تسجيل التطبيق عند ${name} مرة واحدة، ثم وضع الـ Client ID في ملف si-mail.config.json. الخطوات في ملف README.`, `Signing in with ${name} needs the app to be registered with ${name} once, and its client ID placed in si-mail.config.json. The steps are in the README.`)}</div>;
  return <div className="note"><span className="grow">{waiting ? t(`أكمل الدخول في تبويب ${name} الذي فُتح.`, `Finish signing in on the ${name} tab that opened.`) : t(`ستفتح صفحة ${name} الرسمية. كلمة مرورك لا تمر على SI-Mail، ويُحفظ إذن الدخول في خزنة جهازك.`, `The official ${name} page opens. SI-Mail never sees your password; the permission is kept in your keychain.`)}
    {provider === 'microsoft' && !waiting && <> {t('لحسابات Hotmail وOutlook.com فعّل IMAP أولًا من: Settings ثم Mail ثم Forwarding and IMAP.', 'For Hotmail and Outlook.com, first turn on IMAP under Settings, Mail, Forwarding and IMAP.')}</>}</span></div>;
}

function Server({ label, value, onChange, ports }: { label: string; value: ServerEndpoint; onChange: (v: ServerEndpoint) => void; ports: Record<Security, number> }) {
  return <div className="grid server">
    <Field label={label}><input required dir="ltr" value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value })} /></Field>
    <Field label={t('التشفير', 'Security')}><select value={value.security} onChange={(e) => { const security = e.target.value as Security; onChange({ ...value, security, port: ports[security] }); }}><option value="tls">SSL/TLS</option><option value="starttls">STARTTLS</option><option value="none">{t('بدون تشفير', 'None')}</option></select></Field>
    <Field label={t('المنفذ', 'Port')}><input required type="number" min={1} max={65535} dir="ltr" value={value.port} onChange={(e) => onChange({ ...value, port: Number(e.target.value) })} /></Field>
  </div>;
}

// ---------- AI ----------
const AI: { id: AiProviderId; name: string; keyHint: string }[] = [
  { id: 'anthropic', name: 'Claude (Anthropic)', keyHint: 'sk-ant-…' }, { id: 'openai', name: 'OpenAI', keyHint: 'sk-…' }, { id: 'gemini', name: 'Gemini (Google)', keyHint: 'AIza…' }, { id: 'deepseek', name: 'DeepSeek', keyHint: 'sk-…' },
];
function Ai({ onToast }: Props) {
  const [s, setS] = useState<AiSettingsView | null>(null);
  const [keys, setKeys] = useState<Partial<Record<AiProviderId, string>>>({});
  const [models, setModels] = useState<Partial<Record<AiProviderId, string[]>>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { rpc('ai.settings').then(setS).catch((e) => setError(errorText(e))); }, []);
  if (!s) return error ? <p className="error">{error}</p> : <Spinner />;
  const id = s.active, cfg = s.providers[id], meta = AI.find((x) => x.id === id)!;
  const patch = (x: Partial<typeof cfg>) => setS({ ...s, providers: { ...s.providers, [id]: { ...cfg, ...x } } });
  const load = async () => {
    setBusy('models'); setError('');
    try {
      const list = await rpc('ai.models', { provider: id, key: keys[id] || undefined, baseUrl: cfg.baseUrl || undefined });
      setModels({ ...models, [id]: list });
      onToast(t(`المفتاح يعمل، ${list.length} موديل متاح`, `The key works, ${list.length} models available`));
    } catch (e) { setError(errorText(e)); }
    setBusy('');
  };
  const save = async (k = keys) => {
    setBusy('save'); setError('');
    const { hasKey: _, ...settings } = s;
    try { setS(await rpc('ai.save', { settings, keys: k })); setKeys({}); onToast(t('حُفظت الإعدادات', 'Saved')); } catch (e) { setError(errorText(e)); }
    setBusy('');
  };
  const list = models[id] ?? [];
  const model = (field: 'fastModel' | 'smartModel', label: string, hint: string) => (
    <Field label={label} hint={hint}>{list.length
      ? <select value={cfg[field]} onChange={(e) => patch({ [field]: e.target.value })}>{!list.includes(cfg[field]) && <option value={cfg[field]}>{cfg[field] || t('اختر موديل…', 'Choose a model…')}</option>}{list.map((m) => <option key={m}>{m}</option>)}</select>
      : <input dir="ltr" value={cfg[field]} onChange={(e) => patch({ [field]: e.target.value.trim() })} placeholder={t('اضغط «فحص المفتاح» لعرض القائمة', 'Press “Check key” to list models')} />}</Field>
  );
  return <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <h2>{t('الذكاء الاصطناعي', 'AI')}</h2>
    <p className="muted">{t('اختر المزوّد وضع مفتاح الـ API الخاص بك. نص الرسالة يُرسل للمزوّد فقط لما تضغط زر من أزرار الذكاء الاصطناعي.', 'Choose a provider and enter your API key. Message text is sent to the provider only when you press an AI button.')}</p>
    <div className="seg" role="radiogroup">{AI.map((x) => <button type="button" role="radio" aria-checked={id === x.id} key={x.id} className={id === x.id ? 'on' : ''} onClick={() => { setError(''); setS({ ...s, active: x.id }); }}><Mono s={x.name} />{x.name}{s.hasKey[x.id] && <Check size={14} />}</button>)}</div>
    <Field label={t(`مفتاح ${meta.name}`, `${meta.name} API key`)} hint={s.hasKey[id] ? t('فيه مفتاح محفوظ في خزنة النظام. اكتب مفتاحًا جديدًا لاستبداله.', 'A key is saved in the system keychain. Type a new one to replace it.') : undefined}>
      <div className="row"><input className="grow" type="password" dir="ltr" autoComplete="off" value={keys[id] ?? ''} placeholder={s.hasKey[id] ? '••••••••••••' : meta.keyHint} onChange={(e) => setKeys({ ...keys, [id]: e.target.value || undefined })} />
        <Btn variant="ai" busy={busy === 'models'} disabled={!keys[id] && !s.hasKey[id]} onClick={() => void load()}>{t('فحص المفتاح', 'Check key')}</Btn>
        {s.hasKey[id] && <Btn icon={Trash2} variant="ghost" title={t('حذف المفتاح', 'Delete key')} onClick={() => void save({ [id]: '' })} />}</div></Field>
    <div className="grid">
      {model('fastModel', t('الموديل السريع', 'Fast model'), t('للتلخيص والترجمة وترتيب الأولويات', 'Summaries, translation and triage'))}
      {model('smartModel', t('موديل الكتابة', 'Writing model'), t('لصياغة الردود والأسئلة', 'Drafting replies and questions'))}
    </div>
    <details><summary>{t('متقدم', 'Advanced')}</summary><Field label={t('عنوان API مخصص (اختياري)', 'Custom API address (optional)')} hint={t('لبوابة داخلية أو خدمة متوافقة. تغييره يتطلب إدخال المفتاح من جديد.', 'For a gateway or compatible service. Changing it requires entering the key again.')}><input dir="ltr" value={cfg.baseUrl ?? ''} onChange={(e) => patch({ baseUrl: e.target.value.trim() || undefined })} placeholder="https://" /></Field></details>
    {error && <p className="error" role="alert">{error}</p>}
    <Btn type="submit" variant="primary" icon={Check} busy={busy === 'save'}>{t('حفظ', 'Save')}</Btn>
  </form>;
}

// ---------- General ----------
function General({ onPrefs, onUpdateCheck, composing }: Props) {
  const [p, setP] = useState<Prefs>({ ...prefs });
  const set = (x: Partial<Prefs>) => { setP({ ...p, ...x }); void savePrefs(x).then(onPrefs); };
  return <>
    <h2>{t('عام', 'General')}</h2>
    <div className="grid">
      <Field label={t('اللغة', 'Language')}><select value={p.lang} onChange={(e) => set({ lang: e.target.value as Prefs['lang'] })}><option value="ar">العربية</option><option value="en">English</option></select></Field>
      <Field label={t('المظهر', 'Theme')}><select value={p.theme} onChange={(e) => set({ theme: e.target.value as Prefs['theme'] })}><option value="auto">{t('حسب النظام', 'System')}</option><option value="light">{t('فاتح', 'Light')}</option><option value="dark">{t('داكن', 'Dark')}</option></select></Field>
    </div>
    <label className="check"><input type="checkbox" checked={p.notifications} onChange={(e) => set({ notifications: e.target.checked })} /> {t('إشعار عند وصول بريد جديد', 'Notify me about new mail')}</label>
    <label className="check"><input type="checkbox" checked={p.sound} onChange={(e) => { set({ sound: e.target.checked }); if (e.target.checked) void chime().catch(() => {}); }} /> {t('نغمة خفيفة عند وصول بريد جديد', 'Play a soft sound for new mail')}</label>
    <label className="check"><input type="checkbox" checked={p.remoteImages} onChange={(e) => set({ remoteImages: e.target.checked })} /> {t('عرض الصور الخارجية دائمًا (يكشف للمرسل أنك فتحت الرسالة)', 'Always show remote images (tells senders you opened the message)')}</label>
    <UpdateSettings onStatus={onUpdateCheck} composing={composing} />
  </>;
}
