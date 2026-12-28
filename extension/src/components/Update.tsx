import { Copy, Download, ExternalLink, PartyPopper, Puzzle, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Updated } from '../background.ts';
import type { UpdateStatus } from '../../../shared/types.ts';
import { prefs, savePrefs, t } from '../i18n.ts';
import { errorText, on, rpc, setIdle } from '../rpc.ts';
import { Btn } from './ui.tsx';

export function useUpdate(): { status: UpdateStatus | null; check: () => Promise<UpdateStatus> } {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const check = useCallback(async () => { const s = await rpc('update.check'); setStatus(s); return s; }, []);
  // Being offline must never stop anyone from reading mail, so a failed check is silent here.
  useEffect(() => {
    let last = 0;
    const look = () => { if (!document.hidden && Date.now() - last > RECHECK_MS) { last = Date.now(); void check().catch(() => {}); } };
    look();
    document.addEventListener('visibilitychange', look);
    const off = on('update.available', setStatus);
    return () => { off(); document.removeEventListener('visibilitychange', look); };
  }, [check]);
  return { status, check };
}

/** Coming back to the app looks for an update again after this long. */
const RECHECK_MS = 15 * 60_000;
/** How long the tab must stay in the background, or untouched on screen, before an update may reload it. */
const AWAY_MS = 30_000;
const STILL_MS = 5 * 60_000;
/** `busy`: something is open that a reload would throw away. */
export function useIdleReport(busy: boolean): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readingOrWriting = () => document.querySelector('dialog[open]') || [...document.querySelectorAll('textarea')].some((x) => x.value.trim());
    const look = () => {
      clearTimeout(timer);
      setIdle(false);
      if (busy) return;
      timer = document.hidden ? setTimeout(() => setIdle(!readingOrWriting()), AWAY_MS)
        // On screen, an AI answer may still be being read.
        : setTimeout(() => setIdle(!readingOrWriting() && !document.querySelector('.ai-out')), STILL_MS);
    };
    let moved = 0;
    const active = () => { if (Date.now() - moved > 1000) { moved = Date.now(); look(); } };
    const signs = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;
    look();
    document.addEventListener('visibilitychange', look);
    for (const s of signs) window.addEventListener(s, active, { passive: true, capture: true });
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', look); for (const s of signs) window.removeEventListener(s, active, { capture: true }); };
  }, [busy]);
}

/** After an update: what changed. If the browser still runs old files: how to fix that, step by step. */
export function UpdateNews() {
  const [news, setNews] = useState<Updated | null>(null);
  const [folder, setFolder] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const running = chrome.runtime.getManifest().version;
    void chrome.storage.local.get<{ updated?: Updated; reloadedFor?: string }>(['updated', 'reloadedFor']).then(async ({ updated, reloadedFor }) => {
      if (updated?.version === running) setNews(updated);
      const i = await rpc('engine.info');
      // Shown only once a reload has already failed to bring in the new files.
      if (i.extensionDir && i.extensionVersion !== running && reloadedFor === i.extensionVersion) setFolder(i.extensionDir);
    }).catch(() => {});
  }, []);
  if (folder) return <aside className="update-bar steps" role="status"><Puzzle size={18} /><div className="grow"><b>{t('خطوة واحدة ليعمل التحديث التلقائي', 'One step to turn on automatic updates')}</b>
    <ol><li>{t('انسخ المسار، ثم افتح صفحة الإضافات واضغط Remove عند SI-Mail. حسابك يبقى محفوظًا.', 'Copy the path, open the extensions page and press Remove on SI-Mail. Your account is kept.')}</li><li>{t('اضغط Load unpacked، ثم الصق المسار واختر المجلد. على Mac اضغط ⌘⇧G قبل اللصق.', 'Press Load unpacked, paste the path and select the folder. On a Mac press ⌘⇧G before pasting.')}</li></ol>
    <div className="row"><Btn icon={Copy} onClick={() => void navigator.clipboard.writeText(folder).then(() => setCopied(true))}>{copied ? t('نُسخ', 'Copied') : t('انسخ المسار', 'Copy path')}</Btn><Btn variant="primary" icon={ExternalLink} disabled={!copied} onClick={() => void chrome.tabs.create({ url: 'chrome://extensions' })}>{t('افتح صفحة الإضافات', 'Open extensions page')}</Btn></div></div>
    <Btn icon={X} variant="ghost" title={t('لاحقًا', 'Later')} onClick={() => setFolder('')} /></aside>;
  if (news) return <aside className="update-bar" role="status"><PartyPopper size={18} /><div className="grow"><b>{t(`تم التحديث إلى ${news.version}`, `Updated to ${news.version}`)}</b><Notes s={news} /></div>
    <Btn icon={X} variant="ghost" title={t('إغلاق', 'Close')} onClick={() => { setNews(null); void chrome.storage.local.remove('updated'); }} /></aside>;
  return null;
}

const Notes = ({ s }: { s: Pick<UpdateStatus, 'notes'> }) => {
  const list = s.notes[prefs.lang].length ? s.notes[prefs.lang] : s.notes[prefs.lang === 'ar' ? 'en' : 'ar'];
  return list.length ? <ul dir="auto">{list.map((n) => <li key={n}>{n}</li>)}</ul> : null;
};

function Install({ s, auto }: { s: UpdateStatus; auto?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true); setError('');
    try {
      await rpc('update.install');
      // Reloading closes this tab; the service worker opens it again.
      await chrome.storage.local.set({ reopen: { at: Date.now(), active: true }, updated: { version: s.latest, notes: s.notes } });
      chrome.runtime.reload();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  useEffect(() => { if (auto && s.canInstall) void go(); }, []);
  return <>
    {s.canInstall ? <Btn variant="primary" icon={Download} busy={busy} onClick={() => void go()}>{busy ? t('جاري التحديث…', 'Updating…') : t('حدّث الآن', 'Update now')}</Btn>
      : s.page && <a className="btn primary" href={s.page} target="_blank" rel="noreferrer"><ExternalLink size={17} />{t('افتح صفحة التحديث', 'Open the update page')}</a>}
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

export function UpdateBanner({ s, composing }: { s: UpdateStatus; composing: boolean }) {
  const [hidden, setHidden] = useState('');
  const [failed, setFailed] = useState('');
  useEffect(() => {
    void chrome.storage.local.get<{ updateFailed?: string }>('updateFailed').then((x) => setFailed(x.updateFailed ?? ''));
    const f = (c: Record<string, chrome.storage.StorageChange>) => { if (c.updateFailed) setFailed(String(c.updateFailed.newValue ?? '')); };
    chrome.storage.onChanged.addListener(f);
    return () => chrome.storage.onChanged.removeListener(f);
  }, []);
  // Installing reloads the app, so it is not offered while a message is being written.
  if (!s.available || composing || hidden === s.latest) return null;
  // It is about to happen by itself; nothing to ask.
  if (s.canInstall && prefs.autoUpdate && failed !== s.latest) return null;
  return <aside className="update-bar" role="status"><Download size={18} /><div className="grow"><b>{t(`الإصدار ${s.latest} متاح`, `Version ${s.latest} is available`)}</b><Notes s={s} /></div><Install s={s} />
    <Btn icon={X} variant="ghost" title={t('لاحقًا', 'Later')} onClick={() => setHidden(s.latest!)} /></aside>;
}

export function UpdateGate({ s }: { s: UpdateStatus }) {
  return <div className="center setup gate"><img src="/logo.svg" width={72} height={72} alt="" />
    <h1>{t('تحديث مطلوب', 'Update required')}</h1>
    <p>{t(`إصدارك ${s.current} لم يعد مدعومًا. حدّث إلى ${s.latest} لتكمل؛ حساباتك وإعداداتك تبقى كما هي.`, `Version ${s.current} is no longer supported. Update to ${s.latest} to continue; your accounts and settings stay as they are.`)}</p>
    <Notes s={s} /><Install s={s} auto={prefs.autoUpdate} /></div>;
}

export function UpdateSettings({ onStatus, composing }: { onStatus: () => Promise<UpdateStatus>; composing: boolean }) {
  const [s, setS] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState(prefs.autoUpdate);
  const running = chrome.runtime.getManifest().version;
  const check = async () => { setBusy(true); setError(''); try { setS(await onStatus()); } catch (e) { setError(errorText(e)); } setBusy(false); };
  useEffect(() => {
    void check();
  }, []);
  return <section className="card">
    <div className="row"><div className="grow"><b>{t('إصدار SI-Mail', 'SI-Mail version')} <bdi>{running}</bdi></b>
      <div className="muted">{!s ? '' : !s.configured ? t('لم يُضبط رابط التحديثات في هذه النسخة بعد', 'No update address is set in this copy yet') : s.available ? t(`الإصدار ${s.latest} متاح`, `Version ${s.latest} is available`) : t('أنت على أحدث إصدار', 'You are up to date')}</div></div>
      {s?.available ? (composing ? <span className="muted">{t('أنهِ الرسالة المفتوحة أولًا', 'Finish the open message first')}</span> : <Install s={s} />) : <Btn icon={RefreshCw} busy={busy} disabled={s?.configured === false} onClick={() => void check()}>{t('تحقق من التحديثات', 'Check for updates')}</Btn>}</div>
    {s?.available && <Notes s={s} />}
    <label className="check"><input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); void savePrefs({ autoUpdate: e.target.checked }); }} /> {t('حدّث التطبيق تلقائيًا (مُستحسن)', 'Update the app automatically (recommended)')}</label>
    {error && <p className="error">{error}</p>}
  </section>;
}
