import {
  Archive, Bot, CalendarDays, Tags, CircleAlert, CircleCheck, Download, FileText, Flag, Folder as FolderIcon, FolderInput, Inbox, Mail, MailOpen, Menu as MenuIcon, Moon, PanelRightClose, Paperclip, Pencil, Pin, PinOff, RefreshCw, Reply, Search, Send, Settings as Gear, ShieldAlert, ArrowUpDown, Star, Sun, Trash2, UserPlus, Zap,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, at, dayKey } from '../../shared/calendar.ts';
import { colorsOf, labelRules, myAddresses } from '../../shared/colors.ts';
import { HOST_NAME, type AccountConfig, type ColorRule, type DecideView, type FlagPatch, type Folder, type FolderRole, type MailRecord, type MessageFull, type MessageSummary, type TriagePriority, type TicketStatus, type TriageResult } from '../../shared/types.ts';
import { between, loadCalendar, useCalendar } from './calendar.ts';
import { SentFlight } from './components/Art.tsx';
import { Calendar, EventEditor, type EditorStart } from './components/Calendar.tsx';
import { Composer, type ComposeStart } from './components/Composer.tsx';
import { Home } from './components/Home.tsx';
import { Organizer, RecordMarks } from './components/Organizer.tsx';
import { Palette, type Command } from './components/Palette.tsx';
import { folderName, Reader, type AiReply } from './components/Reader.tsx';
import { Settings, type SettingsTab } from './components/Settings.tsx';
import { UpdateBanner, UpdateGate, UpdateNews, useIdleReport, useUpdate } from './components/Update.tsx';
import { Avatar, Btn, Empty, Menu, Skeleton, Spinner } from './components/ui.tsx';
import { remember } from './contacts.ts';
import { colorNames, priorityNames, setLabelTints } from './decisions.ts';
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
    setSettings(null); setNav(false); setPane(null); setActive(accountId);
    if (folderId) setLastFolder((l) => ({ ...l, [accountId]: folderId }));
    if (prefs.account !== accountId) void savePrefs({ account: accountId });
  }, []);
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [compose, setCompose] = useState<(ComposeStart & { key: number }) | null>(null);
  const [nav, setNav] = useState(false);
  /** What takes the place of the mailbox */
  const [pane, setPane] = useState<'organizer' | 'calendar' | null>(null);
  const [event, setEvent] = useState<EditorStart | null>(null);
  const events = useCalendar();
  const [palette, setPalette] = useState(false);
  const [decide, setDecide] = useState<DecideView | null>(null);
  const takeDecide = useCallback((v: DecideView) => { setLabelTints(v.labels); setDecide(v); }, []);
  const update = useUpdate();
  useIdleReport(!!compose || !!settings || !!event);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.code === 'KeyK' && (e.metaKey || e.ctrlKey) && !document.querySelector('dialog[open]')) { e.preventDefault(); setPalette((p) => !p); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  useEffect(() => {
    const show = (at: unknown) => { if (Number(at) > Date.now() - 30_000) { void chrome.storage.local.remove('showCalendar'); setSettings(null); setPane('calendar'); } };
    const h = (c: Record<string, chrome.storage.StorageChange>) => show(c.showCalendar?.newValue);
    void chrome.storage.local.get<{ showCalendar?: number }>('showCalendar').then((x) => show(x.showCalendar));
    chrome.storage.onChanged.addListener(h);
    return () => chrome.storage.onChanged.removeListener(h);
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
      void loadCalendar().catch(() => {});
      rpc('decide.settings').then(takeDecide, () => {});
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
      if (!n || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || settings || document.querySelector('dialog[open]') || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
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
  const favoriteIds = account ? prefs.favoriteFolders[account.id] ?? [] : [];
  const favorites = favoriteIds.flatMap((id) => list?.find((f) => f.id === id) ?? []);
  const toggleFavorite = (id: string) => {
    if (!account) return;
    const ids = prefs.favoriteFolders[account.id] ?? [];
    setPref({ favoriteFolders: { ...prefs.favoriteFolders, [account.id]: ids.includes(id) ? ids.filter((f) => f !== id) : [...ids, id] } });
  };
  const todayLeft = between(events, Date.now(), +addDays(at(dayKey(Date.now())), 1)).length;
  const dark = isDark();
  const commands: Command[] = [
    ...(account ? [{ label: t('رسالة جديدة', 'New message'), hint: 'C', icon: Pencil, run: () => openCompose({ mode: 'new', account }) }] : []),
    ...(account ? [{ label: t('التصنيفات والبحث', 'Organise and search'), icon: Tags, run: () => { setSettings(null); setPane('organizer'); } }] : []),
    { label: t('التقويم والتذكيرات', 'Calendar and reminders'), icon: CalendarDays, run: () => { setSettings(null); setPane('calendar'); } },
    { label: t('موعد جديد', 'New event'), icon: CalendarDays, run: () => setEvent({}) },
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
      {settings ? <Settings key={settings} tab={settings} accounts={accounts} onAccounts={loadAccounts} onClose={() => setSettings(null)} onPrefs={onPrefs} onToast={say} onDecide={takeDecide} onUpdateCheck={update.check} composing={!!compose} /> : <>
        <aside className={`sidebar ${nav ? 'open' : ''} ${prefs.rail && !nav ? 'rail' : ''}`}>
          <div className="brand"><img src="/logo.svg" width={34} height={34} alt="" /><b className="grow">SI-Mail</b>
            <Btn icon={PanelRightClose} variant="ghost" className="fold" title={prefs.rail ? t('توسيع القائمة', 'Expand sidebar') : t('طي القائمة', 'Collapse sidebar')} aria-expanded={!prefs.rail} onClick={() => setPref({ rail: !prefs.rail })} /></div>
          <Btn variant="primary" icon={Pencil} className="new" onClick={() => account && openCompose({ mode: 'new', account })}>{t('رسالة جديدة', 'New message')}</Btn>
          {account && <button className={`nav organize ${pane === 'organizer' ? 'on' : ''}`} title={t('التصنيفات والبحث', 'Organise and search')} onClick={() => { setNav(false); setPane('organizer'); }}><Tags size={18} />{t('التصنيفات والبحث', 'Organise and search')}</button>}
          <button className={`nav ${pane === 'calendar' ? 'on' : ''}`} title={t('التقويم', 'Calendar')} onClick={() => { setNav(false); setPane('calendar'); }}><CalendarDays size={18} /><span className="grow">{t('التقويم', 'Calendar')}</span>{todayLeft > 0 && <span className="count" title={t('مواعيد باقية اليوم', 'Events left today')}>{todayLeft}</span>}</button>
          {accounts.length > 1 && <AccountTabs accounts={accounts} active={account?.id} folders={folders} errors={folderErr} onPick={(id) => go(id)} />}
          {account && <nav className="scroll">
            <h3 dir="ltr" title={account.email}>{account.email}</h3>
            {folderErr[account.id] ? <div className="error small">{folderErr[account.id]} <button className="linkish" onClick={() => void loadFolders(account.id)}>{t('إعادة المحاولة', 'Retry')}</button></div> : !list && <Spinner />}
            {!!favorites.length && <section className="favorites" aria-label={t('المجلدات المفضلة', 'Favorite folders')}>
              <h3>{t('المفضلة', 'Favorites')}</h3>
              {favorites.map((f) => <FolderNav key={f.id} f={f} shortcut favorite onOpen={() => go(account.id, f.id)} onFavorite={() => toggleFavorite(f.id)} />)}
            </section>}
            {list?.map((f) => <FolderNav key={f.id} f={f} current={!pane && place?.folderId === f.id} favorite={favoriteIds.includes(f.id)}
              onOpen={() => go(account.id, f.id)} onFavorite={() => toggleFavorite(f.id)} />)}
          </nav>}
          <div className="foot">
            <button className="nav" title={t('الإعدادات', 'Settings')} onClick={() => setSettings('general')}><Gear size={18} />{t('الإعدادات', 'Settings')}</button>
            <Btn icon={Search} variant="ghost" title={t('الأوامر السريعة (Ctrl+K)', 'Quick commands (Ctrl+K)')} onClick={() => setPalette(true)} />
            <Btn icon={dark ? Sun : Moon} variant="ghost" title={dark ? t('الوضع الفاتح', 'Light mode') : t('الوضع الداكن', 'Dark mode')} onClick={() => setPref({ theme: dark ? 'light' : 'dark' })} />
          </div>
        </aside>
        {nav && <div className="scrim" onClick={() => setNav(false)} />}
        {pane === 'calendar' ? <Calendar onEdit={setEvent} onClose={() => setPane(null)} onToast={say} onOpenMail={(accountId, folderId, id) => { reopenId.current = id; go(accountId, folderId); }} />
          : pane === 'organizer' && account && list
          ? <Organizer account={account} folders={list} onToast={say} onClose={() => setPane(null)} onAiSettings={() => setSettings('ai')}
            onOpen={(folderId, id) => { reopenId.current = id; go(account.id, folderId); }} />
          : place && account && list
          ? <Mailbox key={`${place.accountId}/${place.folderId}`} place={place} account={account} folders={list} composing={!!compose} decide={decide} reopenId={reopenId}
            onCompose={openCompose} onToast={say} onFolders={() => void loadFolders(place.accountId)} onNav={() => setNav(true)} onAiSettings={() => setSettings('ai')} onFolder={(folderId) => go(place.accountId, folderId)} onEvent={setEvent} onCalendar={() => setPane('calendar')} />
          : <div className="center grow list">{!(account && folderErr[account.id]) && <Spinner />}</div>}
      </>}
      {compose && <Composer key={compose.key} start={compose} accounts={accounts} onClose={() => setCompose(null)} onToast={say} onChanged={() => { void loadFolders(compose.account.id); window.dispatchEvent(new Event('si-refresh')); }} />}
      {event && <EventEditor start={event} onClose={() => setEvent(null)} onToast={say} />}
      <SentFlight />
      {toast && <div className={`toast ${toast.error ? 'bad' : ''}`} role="status" onClick={() => setToast(null)}>{toast.error ? <CircleAlert size={20} /> : <CircleCheck size={20} />}{toast.text}</div>}
      {palette && <Palette commands={commands} onClose={() => setPalette(false)} onSearch={(q) => { setSettings(null); setTimeout(() => window.dispatchEvent(new CustomEvent('si-search', { detail: q }))); }} />}
    </div>
  );
}

function FolderNav({ f, shortcut, current, favorite, onOpen, onFavorite }: { f: Folder; shortcut?: boolean; current?: boolean; favorite: boolean; onOpen: () => void; onFavorite: () => void }) {
  const Icon = f.role ? ICONS[f.role] : FolderIcon;
  const name = folderName(f);
  const count = f.role === 'drafts' ? f.total : f.unread;
  const action = favorite ? t('إزالة من المفضلة', 'Remove from favorites') : t('إضافة إلى المفضلة', 'Add to favorites');
  return <div className={`folder-nav ${current ? 'current' : ''}`}>
    <button type="button" data-tooltip={name} className={`nav ${current ? 'on' : ''}`} aria-label={name} aria-current={current || undefined} style={{ paddingInlineStart: 12 + (shortcut ? 0 : f.depth * 16) }} onClick={onOpen}>
      <Icon size={18} /><span className="grow ellipsis"><bdi>{name}</bdi></span>
      {count > 0 && <span className={`count ${f.role === 'inbox' ? 'hot' : ''}`}>{count}</span>}
    </button>
    <Btn icon={Star} className="folder-star" variant="ghost" title={action} aria-label={`${action} (${name})`} aria-pressed={favorite} onClick={onFavorite} />
  </div>;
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

interface BoxProps { /** Message to open once, after an update reloaded the app */ reopenId: { current?: string }; place: Place; account: AccountConfig; folders: Folder[]; composing: boolean; decide: DecideView | null; onCompose: (s: ComposeStart) => void; onToast: (s: string, e?: boolean) => void; onFolders: () => void; onNav: () => void; onAiSettings: () => void; onFolder: (id: string) => void; onEvent: (e: EditorStart) => void; onCalendar: () => void }

function Mailbox({ reopenId, place, account, folders, composing, decide, onCompose, onToast, onFolders, onNav, onAiSettings, onFolder, onEvent, onCalendar }: BoxProps) {
  const { accountId, folderId } = place;
  const folder = folders.find((f) => f.id === folderId);
  const [items, setItems] = useState<MessageSummary[]>([]);
  const [pinned, setPinned] = useState<MessageSummary[]>([]);
  const [pinning, setPinning] = useState(new Set<string>());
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
  /** Colour rule the list is narrowed to */
  const [hue, setHue] = useState<string>();
  useRecords();
  const request = useRef(0);
  const removed = useRef(0);
  const opening = useRef('');

  const load = useCallback(async (from?: string) => {
    const mine = ++request.current;
    setLoading(true); setError('');
    try {
      const page = await rpc('mail.list', { accountId, query: { folderId, limit: PAGE, cursor: from, removed: from ? removed.current : undefined, search: search || undefined, unreadOnly: filter === 'unread' || undefined, flaggedOnly: filter === 'flagged' || undefined, includePinned: !from && !search } });
      if (mine !== request.current) return;
      setItems((cur) => (from ? [...cur, ...page.items.filter((m) => !cur.some((c) => c.id === m.id))] : page.items));
      if (!from) setPinned(page.pinned ?? []);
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
    const patch = (list: MessageSummary[]) => list.map((m) => (ids.includes(m.id) ? { ...m, ...p } : m));
    setItems(patch);
    setPinned(patch);
    setMessage((m) => (m && ids.includes(m.id) ? { ...m, ...p } : m));
  };
  const flag = async (ids: string[], p: FlagPatch) => {
    patchLocal(ids, p);
    if ((filter === 'unread' && p.seen) || (filter === 'flagged' && p.flagged === false)) removed.current += items.filter((m) => ids.includes(m.id)).length;
    try { await rpc('mail.flag', { accountId, folderId, ids, patch: p }); if (p.seen !== undefined) onFolders(); } catch (e) { onToast(errorText(e), true); void load(); }
  };
  const togglePin = async (m: MessageSummary) => {
    if (pinning.has(m.id)) return;
    const pinnedAt = recordFor(accountId, m)?.pinnedAt ? null : new Date().toISOString();
    setPinning((current) => new Set(current).add(m.id));
    try {
      await saveRecord(accountId, m, { pinnedAt });
      setPinned((current) => pinnedAt ? [m, ...current.filter((x) => x.id !== m.id)] : current.filter((x) => x.id !== m.id));
      if (!pinnedAt && !items.some((x) => x.id === m.id)) {
        setChecked((current) => new Set([...current].filter((id) => id !== m.id)));
      }
      onToast(pinnedAt ? t('ثُبّتت الرسالة', 'Message pinned') : t('أُلغي تثبيت الرسالة', 'Message unpinned'));
    } catch (e) { onToast(errorText(e), true); }
    finally { setPinning((current) => new Set([...current].filter((id) => id !== m.id))); }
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
    const at = shown.findIndex((m) => m.id === openId);
    const rest = shown.filter((m) => !ids.includes(m.id));
    setItems((current) => current.filter((m) => !ids.includes(m.id)));
    setPinned((current) => current.filter((m) => !ids.includes(m.id)));
    setChecked(new Set());
    removed.current += items.filter((m) => ids.includes(m.id)).length;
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

  const outgoing = folder?.role === 'sent' || folder?.role === 'drafts';
  const mine = myAddresses(account);
  const rules = [...prefs.colors, ...labelRules(decide?.labels ?? [])];
  const hues = new Map<string, ColorRule[]>(outgoing ? [] : [...items, ...pinned].map((m) => [m.id, colorsOf(rules, m, mine, recordFor(accountId, m))]));
  const used = rules.filter((c) => c.id === hue || [...hues.values()].some((l) => l.includes(c)));
  const inHue = (m: MessageSummary) => !hue || !!hues.get(m.id)?.some((c) => c.id === hue);
  const pinTime = (m: MessageSummary) => recordFor(accountId, m)?.pinnedAt;
  const listed = new Set(items.map((m) => m.id));
  const extraPins = search ? [] : pinned.filter((m) => !listed.has(m.id) && (filter === 'all' || (filter === 'unread' ? !m.seen : m.flagged)));
  const atTop = [...items, ...extraPins].filter(inHue).flatMap((m) => {
    const at = pinTime(m);
    return at ? [{ m, at }] : [];
  }).sort((a, b) => b.at.localeCompare(a.at)).map(({ m }) => m);
  const rest = items.filter((m) => !pinTime(m) && inHue(m));
  const groups = triage.size ? byPriority(rest, triage) : byDate(rest);
  if (atTop.length) groups.unshift({ title: t('المثبّتة', 'Pinned'), pinned: true, items: atTop });
  const shown = groups.flatMap((g) => g.items);

  // ---------- Keyboard ----------
  const keys = useRef<(e: KeyboardEvent) => void>(undefined);
  keys.current = (e) => {
    if (composing || document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest('input,textarea,select,[contenteditable="true"]')) return;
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
  const allChecked = shown.length > 0 && shown.every((m) => checked.has(m.id));
  return <>
    <section className={`list ${openId ? 'has-open' : ''}`}>
      <header>
        <div className="row"><Btn icon={MenuIcon} variant="ghost" className="only-narrow" title={t('المجلدات', 'Folders')} onClick={onNav} /><h2 className="grow ellipsis" dir="auto">{folder && folderName(folder)}</h2>
          {!outgoing && <Btn variant="ai" icon={ArrowUpDown} busy={sorting} disabled={!items.length} title={t('ترتيب الرسائل المعروضة حسب الأهمية', 'Sort the listed messages by importance')} onClick={() => (triage.size ? setTriage(new Map()) : void prioritize())}>{triage.size ? t('إلغاء الترتيب', 'Clear sorting') : t('رتّب بالأهمية', 'Prioritize')}</Btn>}
          <Btn icon={RefreshCw} variant="ghost" busy={loading} title={t('تحديث المجلد', 'Refresh folder')} onClick={() => { void load(); onFolders(); }} /></div>
        <label className="search"><Search size={16} /><input type="search" dir="auto" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('بحث في هذا المجلد', 'Search this folder')} /></label>
        {checked.size ? <div className="row bulk"><b>{checked.size}</b>
          <Btn icon={MailOpen} variant="ghost" title={t('مقروء', 'Mark read')} onClick={() => { void flag(sel, { seen: true }); setChecked(new Set()); }} />
          <Btn icon={Mail} variant="ghost" title={t('غير مقروء', 'Mark unread')} onClick={() => { void flag(sel, { seen: false }); setChecked(new Set()); }} />
          <Btn icon={Flag} variant="ghost" title={t('تمييز بعلم', 'Flag')} onClick={() => { void flag(sel, { flagged: true }); setChecked(new Set()); }} />
          <Menu icon={FolderInput} title={t('نقل إلى', 'Move to')} items={folders.filter((f) => f.id !== folderId).map((f) => ({ label: folderName(f), depth: f.depth, onPick: () => move(sel, f.id) }))} />
          <Menu icon={Tags} title={t('الحالة', 'Status')} items={(Object.entries(statusNames()) as [TicketStatus, string][]).map(([status, n]) => ({ label: n, onPick: () => { for (const m of shown.filter((x) => checked.has(x.id))) void saveRecord(accountId, m, { status }).catch((e) => onToast(errorText(e), true)); setChecked(new Set()); } }))} />
          <Btn icon={Trash2} variant="ghost" title={t('حذف', 'Delete')} onClick={() => remove(sel)} /><span className="grow" />
          <Btn variant="ghost" onClick={() => setChecked(new Set(allChecked ? [] : shown.map((m) => m.id)))}>{allChecked ? t('إلغاء', 'None') : t('الكل', 'All')}</Btn>
        </div> : <div className="row filters">{([['all', t('الكل', 'All')], ['unread', t('غير مقروء', 'Unread')], ['flagged', t('بعلم', 'Flagged')]] as const).map(([k, n]) => <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{n}</button>)}</div>}
        {!checked.size && !!used.length && <div className="hue-bar" role="group" aria-label={t('تصفية الرسائل المعروضة حسب اللون', 'Filter the listed messages by colour')}>{used.map((c) => <button key={c.id} className={hue === c.id ? 'on' : ''} aria-pressed={hue === c.id} title={colorNames()[c.kind][1]} onClick={() => setHue(hue === c.id ? undefined : c.id)}><i className="hue" style={{ background: c.color }} /><bdi className="ellipsis">{c.value || colorNames()[c.kind][0]}</bdi></button>)}</div>}
      </header>
      <div className="scroll">
        {error && <div className="error pad">{error}</div>}
        {!loading && !error && !shown.length && <Empty icon={Inbox}>{search ? t('لا نتائج لهذا البحث', 'No results') : t('لا توجد رسائل هنا', 'No messages here')}</Empty>}
        {groups.flatMap((g) => [
          <div key={`group-${g.title}`} className={`group ${g.pinned ? 'pinned' : g.tone ?? ''}`}>{g.pinned ? <Pin size={14} /> : g.tone && <i />}{g.title}{(g.pinned || g.tone) && <span>({g.items.length})</span>}</div>,
          ...g.items.map((m) => <Row key={`message-${m.id}`} m={m} who={outgoing ? m.to[0] ?? m.from : m.from} hues={hues.get(m.id) ?? []} open={m.id === openId} checked={checked.has(m.id)} triage={triage.get(m.id)} record={recordFor(accountId, m)} onOpen={() => void open(m)}
            pinning={pinning.has(m.id)} onPin={() => void togglePin(m)} onCheck={() => setChecked((c) => { const n = new Set(c); if (!n.delete(m.id)) n.add(m.id); return n; })} onFlag={() => void flag([m.id], { flagged: !m.flagged })} onSeen={() => void flag([m.id], { seen: !m.seen })} onDelete={() => remove([m.id])} />),
        ])}
        {loading && !shown.length && <Skeleton />}
        {cursor && <div className="center more"><Btn busy={loading} onClick={() => void load(cursor)}>{t('عرض المزيد', 'Load more')}</Btn></div>}
      </div>
    </section>
    <div className={`view ${openId ? 'open' : ''}`}>
      {message ? <Reader key={message.id} decide={decide} onEvent={(m) => onEvent({ from: { accountId, m } })} me={account.email} accountId={accountId} message={message} folders={folders} onCompose={compose} onMailto={(address) => onCompose({ mode: 'new', account, to: [{ name: '', address }] })} onError={(s) => onToast(s, true)}
        pinned={!!pinTime(message)} pinning={pinning.has(message.id)} onPin={() => void togglePin(message)}
        onFlag={() => void flag([message.id], { flagged: !message.flagged })} onUnread={() => { void flag([message.id], { seen: false }); setMessage(null); setOpenId(undefined); }}
        onDelete={() => remove([message.id])} onMove={(id) => move([message.id], id)} onClose={() => { setMessage(null); setOpenId(undefined); }} />
        : openId ? <Skeleton rows={5} /> : <Home onCalendar={onCalendar} name={account.name} folders={folders} items={outgoing ? [] : items} triage={triage} sorting={sorting} canSort={folder?.role === 'inbox'} onPrioritize={() => void prioritize()} onOpen={(m) => void open(m)}
          onFolder={onFolder} onUnread={() => { if (folder?.role === 'inbox') setFilter('unread'); else onFolder(folders.find((f) => f.role === 'inbox')!.id); }} />}
    </div>
  </>;
}

interface Group { title: string; tone?: TriagePriority; pinned?: boolean; items: MessageSummary[] }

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

interface RowProps { m: MessageSummary; /** Matching colour rules; the first one colours the row */ hues: ColorRule[]; who: MessageSummary['from']; open: boolean; checked: boolean; triage?: TriageResult; record?: MailRecord; pinning: boolean; onPin: () => void; onOpen: () => void; onCheck: () => void; onFlag: () => void; onSeen: () => void; onDelete: () => void }
function Row({ m, hues, who, open, checked, triage, record, pinning, onPin, onOpen, onCheck, onFlag, onSeen, onDelete }: RowProps) {
  const pinned = !!record?.pinnedAt;
  return (
    <div className={`msg ${open ? 'on' : ''} ${m.seen ? '' : 'unread'} ${checked ? 'checked' : ''} ${hues.length ? 'tinted' : ''}`} style={hues.length ? { '--hue': hues[0]!.color } as React.CSSProperties : undefined}>
      <label className="pick"><Avatar a={who} /><input type="checkbox" checked={checked} onChange={onCheck} aria-label={t('تحديد', 'Select')} /></label>
      <button className="msg-main" onClick={onOpen}>
        <span className="row"><span className="grow ellipsis who-name" dir="auto">{label(who) || t('(غير معروف)', '(unknown)')}</span>{!!hues.length && <span className="hues" role="img" aria-label={hues.map((c) => c.value || colorNames()[c.kind][0]).join('، ')}>{hues.slice(0, 5).map((c) => <i className="hue" key={c.id} data-tooltip={c.value || colorNames()[c.kind][0]} style={{ background: c.color }} />)}</span>}{m.flagged && <Flag size={14} className="flag-on" />}{m.answered && <Reply size={14} className="muted" />}{m.hasAttachments && <Paperclip size={14} className="muted" />}<time>{shortDate(m.date)}</time></span>
        <span className="ellipsis subject" dir="auto">{m.subject || t('(بدون موضوع)', '(no subject)')}</span>
        {triage ? <span className="ellipsis"><span className={`tag ${triage.priority}`}>{priorityNames()[triage.priority]}</span> <bdi className="muted">{triage.reason}</bdi></span> : <span className="ellipsis preview" dir="auto">{m.preview}</span>}
        {record && <RecordMarks r={record} hidePriority={!!triage} />}
      </button>
      <Btn icon={pinned ? PinOff : Pin} variant="ghost" className="row-pin" title={pinned ? t('إلغاء تثبيت الرسالة', 'Unpin message') : t('تثبيت أعلى القائمة', 'Pin to top')} aria-pressed={pinned} disabled={pinning} onClick={onPin} />
      <div className="hover">
        <Btn icon={Flag} variant="ghost" aria-pressed={m.flagged} className={m.flagged ? 'flag-on' : ''} title={m.flagged ? t('إزالة العلم', 'Remove flag') : t('تمييز بعلم', 'Flag for follow-up')} onClick={onFlag} />
        <Btn icon={m.seen ? Mail : MailOpen} variant="ghost" title={m.seen ? t('تعليم كغير مقروء', 'Mark unread') : t('تعليم كمقروء', 'Mark read')} onClick={onSeen} />
        <Btn icon={Trash2} variant="ghost" title={t('حذف', 'Delete')} onClick={onDelete} />
      </div>
    </div>
  );
}
