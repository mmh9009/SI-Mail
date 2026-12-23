import {
  Archive, Bot, Tags, CircleAlert, CircleCheck, Download, FileText, Flag, Folder as FolderIcon, FolderInput, Inbox, Mail, MailOpen, Menu as MenuIcon, Moon, PanelRightClose, Paperclip, Pencil, RefreshCw, Reply, Search, Send, Settings as Gear, ShieldAlert, ArrowUpDown, Sun, Trash2, UserPlus, Zap,
  type LucideIcon,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { HOST_NAME, type AccountConfig, type DecideView, type FlagPatch, type Folder, type FolderRole, type MailRecord, type MessageFull, type MessageSummary, type TriagePriority, type TicketStatus, type TriageResult } from '../../shared/types.ts';
import { SentFlight } from './components/Art.tsx';
import { Composer, type ComposeStart } from './components/Composer.tsx';
import { Home } from './components/Home.tsx';
import { Organizer, RecordMarks } from './components/Organizer.tsx';
import { Palette, type Command } from './components/Palette.tsx';
import { folderName, Reader, type AiReply } from './components/Reader.tsx';
import { Settings, type SettingsTab } from './components/Settings.tsx';
import { UpdateBanner, UpdateGate, UpdateNews, useIdleReport, useUpdate } from './components/Update.tsx';
import { Avatar, Btn, Empty, Menu, Skeleton, Spinner } from './components/ui.tsx';
import { remember } from './contacts.ts';
import { priorityNames } from './decisions.ts';
import { isDark, prefs, savePrefs, shortDate, t } from './i18n.ts';
import { label, type ComposeMode } from './mail.ts';
import { loadRecords, recordFor, saveRecord, statusNames, takeRecords, useRecords } from './records.ts';
import { errorText, on, rpc, type RpcError } from './rpc.ts';

const ICONS: Record<FolderRole, LucideIcon> = { inbox: Inbox, sent: Send, drafts: FileText, trash: Trash2, junk: ShieldAlert, archive: Archive };
const PAGE = 40;
type Filter = 'all' | 'unread' | 'flagged';
interface Place { accountId: string; folderId: string }
export interface View extends Place { openId?: string }

export function App({ onPrefs, resume }: { onPrefs: () => void; resume?: View }) {
  const [accounts, setAccounts] = useState<AccountConfig[] | null>(null);
  const [down, setDown] = useState('');
  const [folders, setFolders] = useState<Record<string, Folder[]>>({});
  const [folderErr, setFolderErr] = useState<Record<string, string>>({});
  const [active, setActive] = useState(resume?.accountId ?? prefs.account);
  /** Folder last opened in each account, so switching back returns to it */
  const [lastFolder, setLastFolder] = useState<Record<string, string>>(resume ? { [resume.accountId]: resume.folderId } : {});
  const reopenId = useRef(resume?.openId);
  /** Without a folder: wherever the user left that account. */
  const go = useCallback((accountId: string, folderId?: string) => {
    setSettings(null); setNav(false); setOrganizing(false); setActive(accountId);
    if (folderId) setLastFolder((l) => ({ ...l, [accountId]: folderId }));
    if (prefs.account !== accountId) void savePrefs({ account: accountId });
  }, []);
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [compose, setCompose] = useState<(ComposeStart & { key: number }) | null>(null);
  const [nav, setNav] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [palette, setPalette] = useState(false);
  const [decide, setDecide] = useState<DecideView | null>(null);
  const update = useUpdate();
  useIdleReport(!!compose || !!settings);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.code === 'KeyK' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setPalette((p) => !p); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const setPref = (p: Parameters<typeof savePrefs>[0]) => void savePrefs(p).then(onPrefs);

  const say = useCallback((text: string, error?: boolean) => setToast({ text, error }), []);
  useEffect(() => { if (!toast) return; const id = setTimeout(() => setToast(null), toast.error ? 8000 : 3000); return () => clearTimeout(id); }, [toast]);

  const loadFolders = useCallback(async (accountId: string) => {
    try {
      const list = await rpc('mail.folders', { accountId });
      setFolders((f) => ({ ...f, [accountId]: list }));
      setFolderErr((e) => ({ ...e, [accountId]: '' }));
    } catch (e) { setFolderErr((x) => ({ ...x, [accountId]: errorText(e) })); }
  }, []);
  const loadAccounts = useCallback(async () => {
    try {
      const list = await rpc('accounts.list');
      setAccounts(list); setDown('');
      rpc('decide.settings').then(setDecide, () => {});
      if (!list.length) setSettings('accounts');
      for (const a of list) void loadFolders(a.id);
    } catch (e) { setDown((e as RpcError).message || 'error'); }
  }, [loadFolders]);
  useEffect(() => { void loadAccounts(); }, [loadAccounts]);
  useEffect(() => on('mail.new', (n) => void loadFolders(n.accountId)), [loadFolders]);
  useEffect(() => on('records.changed', (n) => void loadRecords(n.accountId).catch(() => {})), []);
  const shownAccount = (accounts?.find((a) => a.id === active) ?? accounts?.[0])?.id;
  useEffect(() => { if (shownAccount) void loadRecords(shownAccount).catch(() => {}); }, [shownAccount]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const n = /^Digit([1-9])$/.exec(e.code)?.[1];
      const el = e.target as HTMLElement;
      // Alt+digit types a symbol on a Mac, so it stays a letter key inside text fields.
      if (!n || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || settings || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      const a = accounts?.[Number(n) - 1];
      if (a) { e.preventDefault(); go(a.id); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [accounts, settings, go]);

  const openCompose = useCallback((start: ComposeStart) => {
    setCompose((c) => { if (c) { say(t('أنهِ الرسالة المفتوحة أولًا', 'Finish the open message first'), true); return c; } return { ...start, key: Date.now() }; });
  }, [say]);

  if (down) return <EngineDown message={down} onRetry={() => void loadAccounts()} />;
  if (!accounts) return <Spinner />;
  if (update.status?.mandatory && !compose) return <UpdateGate s={update.status} />;
  const account = accounts.find((a) => a.id === active) ?? accounts[0];
  const list = account && folders[account.id];
  const folder = list && (list.find((f) => f.id === lastFolder[account.id]) ?? list.find((f) => f.role === 'inbox') ?? list[0]);
  const place: Place | null = folder ? { accountId: account.id, folderId: folder.id } : null;
  const dark = isDark();
  const commands: Command[] = [
    ...(account ? [{ label: t('رسالة جديدة', 'New message'), hint: 'C', icon: Pencil, run: () => openCompose({ mode: 'new', account }) }] : []),
    ...(account ? [{ label: t('التصنيفات والبحث', 'Organise and search'), icon: Tags, run: () => { setSettings(null); setOrganizing(true); } }] : []),
    ...accounts.flatMap((a) => (folders[a.id] ?? []).map((f) => ({ label: folderName(f), hint: a.email, icon: f.role ? ICONS[f.role] : FolderIcon, run: () => go(a.id, f.id) }))),
    { label: t('إعدادات الذكاء الاصطناعي', 'AI settings'), icon: Bot, run: () => setSettings('ai') },
    { label: t('إعدادات التصنيف الفوري', 'Classification settings'), icon: Zap, run: () => setSettings('decide') },
    { label: t('إضافة أو تعديل حساب', 'Add or edit an account'), icon: UserPlus, run: () => setSettings('accounts') },
    { label: dark ? t('الوضع الفاتح', 'Light mode') : t('الوضع الداكن', 'Dark mode'), icon: dark ? Sun : Moon, run: () => setPref({ theme: dark ? 'light' : 'dark' }) },
  ];
  return (
    <div className="app">
      {update.status && <UpdateBanner s={update.status} composing={!!compose} />}
      {!compose && !update.status?.available && <UpdateNews />}
      {settings ? <Settings key={settings} tab={settings} accounts={accounts} onAccounts={loadAccounts} onClose={() => setSettings(null)} onPrefs={onPrefs} onToast={say} onDecide={setDecide} onUpdateCheck={update.check} composing={!!compose} /> : <>
        <aside className={`sidebar ${nav ? 'open' : ''} ${prefs.rail && !nav ? 'rail' : ''}`}>
          <div className="brand"><img src="/logo.svg" width={34} height={34} alt="" /><b className="grow">SI-Mail</b>
            <Btn icon={PanelRightClose} variant="ghost" className="fold" title={prefs.rail ? t('توسيع القائمة', 'Expand sidebar') : t('طي القائمة', 'Collapse sidebar')} aria-expanded={!prefs.rail} onClick={() => setPref({ rail: !prefs.rail })} /></div>
          <Btn variant="primary" icon={Pencil} className="new" onClick={() => account && openCompose({ mode: 'new', account })}>{t('رسالة جديدة', 'New message')}</Btn>
          {account && <button className={`nav organize ${organizing ? 'on' : ''}`} title={t('التصنيفات والبحث', 'Organise and search')} onClick={() => { setNav(false); setOrganizing(true); }}><Tags size={18} />{t('التصنيفات والبحث', 'Organise and search')}</button>}
          {accounts.length > 1 && <AccountTabs accounts={accounts} active={account?.id} folders={folders} errors={folderErr} onPick={(id) => go(id)} />}
          {account && <nav className="scroll">
            <h3 dir="ltr" title={account.email}>{account.email}</h3>
            {folderErr[account.id] ? <div className="error small">{folderErr[account.id]} <button className="linkish" onClick={() => void loadFolders(account.id)}>{t('إعادة المحاولة', 'Retry')}</button></div> : !list && <Spinner />}
            {list?.map((f) => {
              const Icon = f.role ? ICONS[f.role] : FolderIcon;
              const here = !organizing && place?.folderId === f.id;
              return <button key={f.id} title={folderName(f)} className={`nav ${here ? 'on' : ''}`} aria-current={here || undefined} style={{ paddingInlineStart: 12 + f.depth * 16 }} onClick={() => go(account.id, f.id)}>
                <Icon size={18} /><span className="grow ellipsis"><bdi>{folderName(f)}</bdi></span>
                {(f.role === 'drafts' ? f.total : f.unread) > 0 && <span className={`count ${f.role === 'inbox' ? 'hot' : ''}`}>{f.role === 'drafts' ? f.total : f.unread}</span>}</button>;
            })}
          </nav>}
          <div className="foot">
            <button className="nav" title={t('الإعدادات', 'Settings')} onClick={() => setSettings('general')}><Gear size={18} />{t('الإعدادات', 'Settings')}</button>
            <Btn icon={Search} variant="ghost" title={t('الأوامر السريعة (Ctrl+K)', 'Quick commands (Ctrl+K)')} onClick={() => setPalette(true)} />
            <Btn icon={dark ? Sun : Moon} variant="ghost" title={dark ? t('الوضع الفاتح', 'Light mode') : t('الوضع الداكن', 'Dark mode')} onClick={() => setPref({ theme: dark ? 'light' : 'dark' })} />
          </div>
        </aside>
        {nav && <div className="scrim" onClick={() => setNav(false)} />}
        {organizing && account && list
          ? <Organizer account={account} folders={list} onToast={say} onClose={() => setOrganizing(false)} onAiSettings={() => setSettings('ai')}
            onOpen={(folderId, id) => { reopenId.current = id; go(account.id, folderId); }} />
          : place && account && list
          ? <Mailbox key={`${place.accountId}/${place.folderId}`} place={place} account={account} folders={list} composing={!!compose} decide={decide} reopenId={reopenId}
            onCompose={openCompose} onToast={say} onFolders={() => void loadFolders(place.accountId)} onNav={() => setNav(true)} onAiSettings={() => setSettings('ai')} onFolder={(folderId) => go(place.accountId, folderId)} />
          : <div className="center grow list">{!(account && folderErr[account.id]) && <Spinner />}</div>}
      </>}
      {compose && <Composer key={compose.key} start={compose} accounts={accounts} onClose={() => setCompose(null)} onToast={say} onChanged={() => { void loadFolders(compose.account.id); window.dispatchEvent(new Event('si-refresh')); }} />}
      <SentFlight />
      {toast && <div className={`toast ${toast.error ? 'bad' : ''}`} role="status" onClick={() => setToast(null)}>{toast.error ? <CircleAlert size={20} /> : <CircleCheck size={20} />}{toast.text}</div>}
      {palette && <Palette commands={commands} onClose={() => setPalette(false)} onSearch={(q) => { setSettings(null); setTimeout(() => window.dispatchEvent(new CustomEvent('si-search', { detail: q }))); }} />}
    </div>
  );
}

/** One letter per account; accounts that share it also show the first letter of their domain, then a number. */
function accountLetters(accounts: AccountConfig[]): string[] {
  const one = accounts.map((a) => a.email.charAt(0).toUpperCase());
  const two = accounts.map((a, i) => (one.filter((x) => x === one[i]).length > 1 ? one[i]! + (a.email.split('@')[1] ?? '').charAt(0).toUpperCase() : one[i]!));
  return two.map((x, i) => (two.filter((y) => y === x).length > 1 ? `${one[i]}${two.slice(0, i + 1).filter((y) => y === x).length}` : x));
}

function AccountTabs({ accounts, active, folders, errors, onPick }: { accounts: AccountConfig[]; active?: string; folders: Record<string, Folder[]>; errors: Record<string, string>; onPick: (id: string) => void }) {
  const letters = accountLetters(accounts);
  return <div className="accounts" role="group" aria-label={t('الحسابات', 'Accounts')}>{accounts.map((a, i) => {
    const unread = folders[a.id]?.find((f) => f.role === 'inbox')?.unread ?? 0;
    const state = errors[a.id] ? t('تعذّر الاتصال', 'Could not connect') : unread ? t(`غير المقروء: ${unread}`, `${unread} unread`) : '';
    const name = [a.email, state].filter(Boolean).join(' · ');
    return <button key={a.id} className={`tone-${i % 6}`} aria-pressed={a.id === active} aria-label={name} title={i < 9 ? `${name}\nAlt+${i + 1}` : name} onClick={() => onPick(a.id)}>
      <span dir="ltr">{letters[i]}</span>{(errors[a.id] || unread > 0) && <b className={errors[a.id] ? 'bad' : ''}>{errors[a.id] ? '!' : unread > 99 ? '99+' : unread}</b>}</button>;
  })}</div>;
}

const RELEASES = 'https://github.com/mmh9009/SI-Mail/releases/latest';
const INSTALLER = /Windows/.test(navigator.userAgent) ? `${RELEASES}/download/SI-Mail-Windows.exe` : /Mac/.test(navigator.userAgent) ? `${RELEASES}/download/SI-Mail-Mac.pkg` : RELEASES;

function EngineDown({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="center setup"><img src="/logo.svg" width={72} height={72} alt="" />
    <h1>{t('محرّك البريد غير متصل', 'The mail engine is not connected')}</h1>
    <p>{t('تعمل الإضافة مع محرّك صغير على جهازك يتصل بسيرفر بريدك. نزّل ملف التثبيت وافتحه مرة واحدة، ثم اضغط «إعادة المحاولة».', 'The extension works with a small engine on your computer that connects to your mail server. Download the installer, open it once, then press “Try again”.')}</p>
    <div className="row"><a className="btn primary" href={INSTALLER} target="_blank" rel="noreferrer"><Download size={17} />{t('تنزيل ملف التثبيت', 'Download the installer')}</a>
      <Btn icon={RefreshCw} onClick={onRetry}>{t('إعادة المحاولة', 'Try again')}</Btn></div>
    <small dir="ltr">{HOST_NAME}: {message}</small></div>;
}

interface BoxProps { /** Message to open once, after an update reloaded the app */ reopenId: { current?: string }; place: Place; account: AccountConfig; folders: Folder[]; composing: boolean; decide: DecideView | null; onCompose: (s: ComposeStart) => void; onToast: (s: string, e?: boolean) => void; onFolders: () => void; onNav: () => void; onAiSettings: () => void; onFolder: (id: string) => void }

function Mailbox({ reopenId, place, account, folders, composing, decide, onCompose, onToast, onFolders, onNav, onAiSettings, onFolder }: BoxProps) {
  const { accountId, folderId } = place;
  const folder = folders.find((f) => f.id === folderId);
  const [items, setItems] = useState<MessageSummary[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [checked, setChecked] = useState(new Set<string>());
  const [openId, setOpenId] = useState<string>();
  const [message, setMessage] = useState<MessageFull | null>(null);
  const [triage, setTriage] = useState(new Map<string, TriageResult>());
  const [sorting, setSorting] = useState(false);
  useRecords();
  const request = useRef(0);
  const removed = useRef(0);
  const opening = useRef('');

  const load = useCallback(async (from?: string) => {
    const mine = ++request.current;
    setLoading(true); setError('');
    try {
      const page = await rpc('mail.list', { accountId, query: { folderId, limit: PAGE, cursor: from, removed: from ? removed.current : undefined, search: search || undefined, unreadOnly: filter === 'unread' || undefined, flaggedOnly: filter === 'flagged' || undefined } });
      if (mine !== request.current) return;
      setItems((cur) => (from ? [...cur, ...page.items.filter((m) => !cur.some((c) => c.id === m.id))] : page.items));
      setCursor(page.nextCursor);
      takeRecords(page.records);
      removed.current = 0;
      remember(page.items.map((m) => m.from));
    } catch (e) { if (mine === request.current) setError(errorText(e)); }
    if (mine === request.current) setLoading(false);
  }, [accountId, folderId, filter, search]);
  useEffect(() => { setChecked(new Set()); void load(); }, [load]);
  useEffect(() => { const id = setTimeout(() => setSearch(query.trim()), 400); return () => clearTimeout(id); }, [query]);
  useEffect(() => on('mail.new', (n) => { if (n.accountId === accountId && (n.folderId === folderId || folder?.role === 'inbox')) void load(); }), [load, accountId, folderId, folder?.role]);
  useEffect(() => { const f = () => void load(); window.addEventListener('si-refresh', f); return () => window.removeEventListener('si-refresh', f); }, [load]);

  useEffect(() => { const f = (e: Event) => { setFilter('all'); setQuery((e as CustomEvent<string>).detail); }; window.addEventListener('si-search', f); return () => window.removeEventListener('si-search', f); }, []);

  const patchLocal = (ids: string[], p: FlagPatch) => {
    setItems((l) => l.map((m) => (ids.includes(m.id) ? { ...m, ...p } : m)));
    setMessage((m) => (m && ids.includes(m.id) ? { ...m, ...p } : m));
  };
  const flag = async (ids: string[], p: FlagPatch) => {
    patchLocal(ids, p);
    if ((filter === 'unread' && p.seen) || (filter === 'flagged' && p.flagged === false)) removed.current += ids.length;
    try { await rpc('mail.flag', { accountId, folderId, ids, patch: p }); if (p.seen !== undefined) onFolders(); } catch (e) { onToast(errorText(e), true); void load(); }
  };
  const open = async (m: MessageSummary) => {
    setOpenId(m.id); setMessage(null);
    opening.current = m.id;
    try {
      const full = await rpc('mail.get', { accountId, folderId, id: m.id });
      if (opening.current !== m.id) return;
      if (folder?.role === 'drafts') { setOpenId(undefined); return onCompose({ mode: 'draft', account, original: full }); }
      setMessage({ ...full, seen: true });
      remember([full.from, ...full.to, ...full.cc]);
      if (!m.seen) void flag([m.id], { seen: true });
    } catch (e) { if (opening.current === m.id) { onToast(errorText(e), true); setOpenId(undefined); } }
  };
  useEffect(() => {
    const id = reopenId.current;
    reopenId.current = undefined;
    if (id) void open({ id, seen: true } as MessageSummary);
  }, []);
  useEffect(() => { void chrome.storage.local.set({ view: { accountId, folderId, openId } satisfies View }); }, [accountId, folderId, openId]);
  const take = async (ids: string[], job: () => Promise<unknown>, done: string) => {
    const at = items.findIndex((m) => m.id === openId);
    const rest = items.filter((m) => !ids.includes(m.id));
    setItems(rest); setChecked(new Set());
    removed.current += ids.length;
    if (openId && ids.includes(openId)) { opening.current = ''; setMessage(null); setOpenId(undefined); const next = rest[Math.min(at, rest.length - 1)]; if (next?.seen && folder?.role !== 'drafts') void open(next); }
    try { await job(); onToast(done); onFolders(); } catch (e) { onToast(errorText(e), true); void load(); }
  };
  const remove = (ids: string[]) => {
    if (folder?.role === 'trash' && !confirm(t('حذف نهائي؟ لا يمكن التراجع.', 'Delete permanently? This cannot be undone.'))) return;
    void take(ids, () => rpc('mail.delete', { accountId, folderId, ids }), folder?.role === 'trash' ? t('حُذفت نهائيًا', 'Deleted permanently') : t('نُقلت إلى المحذوفات', 'Moved to trash'));
  };
  const move = (ids: string[], targetId: string) => void take(ids, () => rpc('mail.move', { accountId, folderId, ids, targetId }), t('نُقلت', 'Moved'));
  const prioritize = async () => {
    setSorting(true);
    try {
      const res = await rpc('ai.triage', { lang: prefs.lang, items: items.slice(0, 60).map((m) => ({ id: m.id, from: `${m.from.name} <${m.from.address}>`, subject: m.subject, preview: m.preview })) });
      setTriage(new Map(res.map((r) => [r.id, r])));
    } catch (e) { onToast(errorText(e), true); if ((e as RpcError).code === 'ai_key') onAiSettings(); }
    setSorting(false);
  };
  const compose = (mode: ComposeMode, m: MessageFull, ai?: AiReply) => onCompose({ mode, account, original: m, ai });

  const groups = triage.size ? byPriority(items, triage) : byDate(items);
  const shown = groups.flatMap((g) => g.items);

  // ---------- Keyboard ----------
  const keys = useRef<(e: KeyboardEvent) => void>(undefined);
  keys.current = (e) => {
    if (composing || e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest('input,textarea,select,[contenteditable="true"]')) return;
    const i = shown.findIndex((m) => m.id === openId);
    const act: Record<string, (() => void) | undefined> = {
      KeyJ: shown[i + 1] && (() => void open(shown[i + 1]!)), KeyK: i > 0 ? () => void open(shown[i - 1]!) : undefined,
      KeyC: () => onCompose({ mode: 'new', account }), KeyR: message ? () => compose('reply', message) : undefined, KeyA: message ? () => compose('replyAll', message) : undefined,
      KeyF: message ? () => compose('forward', message) : undefined, Delete: message ? () => remove([message.id]) : undefined,
      Slash: () => document.querySelector<HTMLInputElement>('.search input')?.focus(),
    };
    const fn = act[e.code];
    if (fn) { e.preventDefault(); fn(); }
  };
  useEffect(() => { const h = (e: KeyboardEvent) => keys.current?.(e); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);

  const sel = [...checked];
  const outgoing = folder?.role === 'sent' || folder?.role === 'drafts';
  return <>
    <section className={`list ${openId ? 'has-open' : ''}`}>
      <header>
        <div className="row"><Btn icon={MenuIcon} variant="ghost" className="only-narrow" title={t('المجلدات', 'Folders')} onClick={onNav} /><h2 className="grow ellipsis" dir="auto">{folder && folderName(folder)}</h2>
          {!outgoing && <Btn variant="ai" icon={ArrowUpDown} busy={sorting} disabled={!items.length} title={t('ترتيب الرسائل المعروضة حسب الأهمية', 'Sort the listed messages by importance')} onClick={() => (triage.size ? setTriage(new Map()) : void prioritize())}>{triage.size ? t('إلغاء الترتيب', 'Clear sorting') : t('رتّب بالأهمية', 'Prioritize')}</Btn>}
          <Btn icon={RefreshCw} variant="ghost" busy={loading} title={t('تحديث', 'Refresh')} onClick={() => { void load(); onFolders(); }} /></div>
        <label className="search"><Search size={16} /><input type="search" dir="auto" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('بحث في هذا المجلد', 'Search this folder')} /></label>
        {checked.size ? <div className="row bulk"><b>{checked.size}</b>
          <Btn icon={MailOpen} variant="ghost" title={t('مقروء', 'Mark read')} onClick={() => { void flag(sel, { seen: true }); setChecked(new Set()); }} />
          <Btn icon={Mail} variant="ghost" title={t('غير مقروء', 'Mark unread')} onClick={() => { void flag(sel, { seen: false }); setChecked(new Set()); }} />
          <Btn icon={Flag} variant="ghost" title={t('تمييز بعلم', 'Flag')} onClick={() => { void flag(sel, { flagged: true }); setChecked(new Set()); }} />
          <Menu icon={FolderInput} title={t('نقل إلى', 'Move to')} items={folders.filter((f) => f.id !== folderId).map((f) => ({ label: folderName(f), depth: f.depth, onPick: () => move(sel, f.id) }))} />
          <Menu icon={Tags} title={t('الحالة', 'Status')} items={(Object.entries(statusNames()) as [TicketStatus, string][]).map(([status, n]) => ({ label: n, onPick: () => { for (const m of items.filter((x) => checked.has(x.id))) void saveRecord(accountId, m, { status }).catch((e) => onToast(errorText(e), true)); setChecked(new Set()); } }))} />
          <Btn icon={Trash2} variant="ghost" title={t('حذف', 'Delete')} onClick={() => remove(sel)} /><span className="grow" />
          <Btn variant="ghost" onClick={() => setChecked(new Set(checked.size === items.length ? [] : items.map((m) => m.id)))}>{checked.size === items.length ? t('إلغاء', 'None') : t('الكل', 'All')}</Btn>
        </div> : <div className="row filters">{([['all', t('الكل', 'All')], ['unread', t('غير مقروء', 'Unread')], ['flagged', t('بعلم', 'Flagged')]] as const).map(([k, n]) => <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{n}</button>)}</div>}
      </header>
      <div className="scroll">
        {error && <div className="error pad">{error}</div>}
        {!loading && !error && !items.length && <Empty icon={Inbox}>{search ? t('لا نتائج لهذا البحث', 'No results') : t('لا توجد رسائل هنا', 'No messages here')}</Empty>}
        {groups.map((g) => <Fragment key={g.title}><div className={`group ${g.tone ?? ''}`}>{g.tone && <i />}{g.title}{g.tone && <span>({g.items.length})</span>}</div>{g.items.map((m) => <Row key={m.id} m={m} who={outgoing ? m.to[0] ?? m.from : m.from} open={m.id === openId} checked={checked.has(m.id)} triage={triage.get(m.id)} record={recordFor(accountId, m)} onOpen={() => void open(m)}
          onCheck={() => setChecked((c) => { const n = new Set(c); if (!n.delete(m.id)) n.add(m.id); return n; })} onFlag={() => void flag([m.id], { flagged: !m.flagged })} onSeen={() => void flag([m.id], { seen: !m.seen })} onDelete={() => remove([m.id])} />)}</Fragment>)}
        {loading && !items.length && <Skeleton />}
        {cursor && <div className="center more"><Btn busy={loading} onClick={() => void load(cursor)}>{t('عرض المزيد', 'Load more')}</Btn></div>}
      </div>
    </section>
    <div className={`view ${openId ? 'open' : ''}`}>
      {message ? <Reader key={message.id} decide={decide} me={account.email} accountId={accountId} message={message} folders={folders} onCompose={compose} onMailto={(address) => onCompose({ mode: 'new', account, to: [{ name: '', address }] })} onError={(s) => onToast(s, true)}
        onFlag={() => void flag([message.id], { flagged: !message.flagged })} onUnread={() => { void flag([message.id], { seen: false }); setMessage(null); setOpenId(undefined); }}
        onDelete={() => remove([message.id])} onMove={(id) => move([message.id], id)} onClose={() => { setMessage(null); setOpenId(undefined); }} />
        : openId ? <Skeleton rows={5} /> : <Home name={account.name} folders={folders} items={outgoing ? [] : items} triage={triage} sorting={sorting} canSort={folder?.role === 'inbox'} onPrioritize={() => void prioritize()} onOpen={(m) => void open(m)}
          onFolder={onFolder} onUnread={() => { if (folder?.role === 'inbox') setFilter('unread'); else onFolder(folders.find((f) => f.role === 'inbox')!.id); }} />}
    </div>
  </>;
}

interface Group { title: string; tone?: TriagePriority; items: MessageSummary[] }

function byPriority(items: MessageSummary[], triage: Map<string, TriageResult>): Group[] {
  const names = priorityNames();
  return (Object.keys(names) as TriagePriority[]).map((p) => ({ title: names[p], tone: p, items: items.filter((m) => (triage.get(m.id)?.priority ?? 'info') === p) })).filter((g) => g.items.length);
}
function byDate(items: MessageSummary[]): Group[] {
  const midnight = new Date().setHours(0, 0, 0, 0), day = 86_400_000;
  const name = (iso: string) => {
    const d = +new Date(iso);
    return d >= midnight ? t('اليوم', 'Today') : d >= midnight - day ? t('أمس', 'Yesterday') : d >= midnight - 6 * day ? t('هذا الأسبوع', 'This week') : d >= midnight - 30 * day ? t('هذا الشهر', 'This month') : t('أقدم', 'Older');
  };
  const out = new Map<string, MessageSummary[]>();
  for (const m of items) { const k = name(m.date); out.set(k, [...(out.get(k) ?? []), m]); }
  return [...out].map(([title, list]) => ({ title, items: list }));
}

interface RowProps { m: MessageSummary; who: MessageSummary['from']; open: boolean; checked: boolean; triage?: TriageResult; record?: MailRecord; onOpen: () => void; onCheck: () => void; onFlag: () => void; onSeen: () => void; onDelete: () => void }
function Row({ m, who, open, checked, triage, record, onOpen, onCheck, onFlag, onSeen, onDelete }: RowProps) {
  return (
    <div className={`msg ${open ? 'on' : ''} ${m.seen ? '' : 'unread'} ${checked ? 'checked' : ''}`}>
      <label className="pick"><Avatar a={who} /><input type="checkbox" checked={checked} onChange={onCheck} aria-label={t('تحديد', 'Select')} /></label>
      <button className="msg-main" onClick={onOpen}>
        <span className="row"><span className="grow ellipsis who-name" dir="auto">{label(who) || t('(غير معروف)', '(unknown)')}</span>{m.flagged && <Flag size={14} className="flag-on" />}{m.answered && <Reply size={14} className="muted" />}{m.hasAttachments && <Paperclip size={14} className="muted" />}<time>{shortDate(m.date)}</time></span>
        <span className="ellipsis subject" dir="auto">{m.subject || t('(بدون موضوع)', '(no subject)')}</span>
        {triage ? <span className="ellipsis"><span className={`tag ${triage.priority}`}>{priorityNames()[triage.priority]}</span> <bdi className="muted">{triage.reason}</bdi></span> : <span className="ellipsis preview" dir="auto">{m.preview}</span>}
        {record && <RecordMarks r={record} hidePriority={!!triage} />}
      </button>
      <div className="hover">
        <button aria-pressed={m.flagged} title={t('تمييز بعلم', 'Flag')} aria-label={t('تمييز بعلم', 'Flag')} onClick={onFlag}><Flag size={15} className={m.flagged ? 'flag-on' : ''} /></button>
        <button title={m.seen ? t('غير مقروء', 'Mark unread') : t('مقروء', 'Mark read')} aria-label={m.seen ? t('غير مقروء', 'Mark unread') : t('مقروء', 'Mark read')} onClick={onSeen}>{m.seen ? <Mail size={15} /> : <MailOpen size={15} />}</button>
        <button title={t('حذف', 'Delete')} aria-label={t('حذف', 'Delete')} onClick={onDelete}><Trash2 size={15} /></button>
      </div>
    </div>
  );
}
