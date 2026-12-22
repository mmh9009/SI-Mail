import { Download, ExternalLink, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { UpdateStatus } from '../../../shared/types.ts';
import { prefs, t } from '../i18n.ts';
import { errorText, on, rpc } from '../rpc.ts';
import { Btn } from './ui.tsx';

export function useUpdate(): { status: UpdateStatus | null; check: () => Promise<UpdateStatus> } {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const check = useCallback(async () => { const s = await rpc('update.check'); setStatus(s); return s; }, []);
  // Being offline must never stop anyone from reading mail, so a failed check is silent here.
  useEffect(() => { void check().catch(() => {}); return on('update.available', setStatus); }, [check]);
  return { status, check };
}

const Notes = ({ s }: { s: UpdateStatus }) => {
  const list = s.notes[prefs.lang].length ? s.notes[prefs.lang] : s.notes[prefs.lang === 'ar' ? 'en' : 'ar'];
  return list.length ? <ul dir="auto">{list.map((n) => <li key={n}>{n}</li>)}</ul> : null;
};

function Install({ s }: { s: UpdateStatus }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true); setError('');
    try {
      await rpc('update.install');
      // Reloading closes this tab; the service worker opens it again.
      await chrome.storage.local.set({ reopen: Date.now() });
      chrome.runtime.reload();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return <>
    {s.canInstall ? <Btn variant="primary" icon={Download} busy={busy} onClick={() => void go()}>{busy ? t('جاري التحديث…', 'Updating…') : t('حدّث الآن', 'Update now')}</Btn>
      : s.page && <a className="btn primary" href={s.page} target="_blank" rel="noreferrer"><ExternalLink size={17} />{t('افتح صفحة التحديث', 'Open the update page')}</a>}
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

export function UpdateBanner({ s, composing }: { s: UpdateStatus; composing: boolean }) {
  const [hidden, setHidden] = useState('');
  // Installing reloads the app, so it is not offered while a message is being written.
  if (!s.available || composing || hidden === s.latest) return null;
  return <aside className="update-bar" role="status"><Download size={18} /><div className="grow"><b>{t(`الإصدار ${s.latest} متاح`, `Version ${s.latest} is available`)}</b><Notes s={s} /></div><Install s={s} />
    <Btn icon={X} variant="ghost" title={t('لاحقًا', 'Later')} onClick={() => setHidden(s.latest!)} /></aside>;
}

export function UpdateGate({ s }: { s: UpdateStatus }) {
  return <div className="center setup gate"><img src="/logo.svg" width={72} height={72} alt="" />
    <h1>{t('تحديث مطلوب', 'Update required')}</h1>
    <p>{t(`إصدارك ${s.current} لم يعد مدعومًا. حدّث إلى ${s.latest} لتكمل؛ حساباتك وإعداداتك تبقى كما هي.`, `Version ${s.current} is no longer supported. Update to ${s.latest} to continue; your accounts and settings stay as they are.`)}</p>
    <Notes s={s} /><Install s={s} /></div>;
}

export function UpdateSettings({ onStatus, composing }: { onStatus: () => Promise<UpdateStatus>; composing: boolean }) {
  const [s, setS] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [folder, setFolder] = useState('');
  const running = chrome.runtime.getManifest().version;
  const check = async () => { setBusy(true); setError(''); try { setS(await onStatus()); } catch (e) { setError(errorText(e)); } setBusy(false); };
  useEffect(() => {
    void check();
    rpc('engine.info').then((i) => { if (i.extensionDir && i.extensionVersion !== running) setFolder(i.extensionDir); }, () => {});
  }, []);
  return <section className="card">
    <div className="row"><div className="grow"><b>{t('إصدار SI-Mail', 'SI-Mail version')} <bdi>{running}</bdi></b>
      <div className="muted">{!s ? '' : !s.configured ? t('لم يُضبط رابط التحديثات في هذه النسخة بعد', 'No update address is set in this copy yet') : s.available ? t(`الإصدار ${s.latest} متاح`, `Version ${s.latest} is available`) : t('أنت على أحدث إصدار', 'You are up to date')}</div></div>
      {s?.available ? (composing ? <span className="muted">{t('أنهِ الرسالة المفتوحة أولًا', 'Finish the open message first')}</span> : <Install s={s} />) : <Btn icon={RefreshCw} busy={busy} disabled={s?.configured === false} onClick={() => void check()}>{t('تحقق من التحديثات', 'Check for updates')}</Btn>}</div>
    {s?.available && <Notes s={s} />}
    {folder && <p className="note warn">{t('المتصفح يشغّل الإضافة من مجلد آخر، فالتحديث لن يظهر. افتح صفحة الإضافات واضغط Load unpacked واختر:', 'The browser runs the extension from another folder, so updates will not show. On the extensions page press Load unpacked and choose:')} <code dir="ltr">{folder}</code></p>}
    {error && <p className="error">{error}</p>}
  </section>;
}
