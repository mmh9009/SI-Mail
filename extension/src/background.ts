/// Service worker: owns the single native-messaging connection and relays it to every open app tab.
import { HOST_NAME, type ChunkFrame, type EngineEvents, type EngineMessage, type RpcMethod, type RpcRequest, type RpcResult, type UpdateStatus } from '../../shared/types.ts';

const APP = 'app.html';
interface Reopen { at: number; active: boolean; windowId?: number; index?: number }
export interface Updated { version: string; notes: UpdateStatus['notes'] }
const pages = new Set<chrome.runtime.Port>();
const idlePages = new Set<chrome.runtime.Port>();
const waiting = new Map<string, chrome.runtime.Port>();
const parts = new Map<string, string[]>();
/** Requests made by the worker itself */
const own = new Map<string, (m: Extract<EngineMessage, { id: string }>) => void>();
let native: chrome.runtime.Port | null = null;

function engine(): chrome.runtime.Port {
  if (native) return native;
  const port = chrome.runtime.connectNative(HOST_NAME);
  native = port;
  void syncFiles().catch(() => {});
  port.onMessage.addListener((m: EngineMessage | ChunkFrame) => {
    if (!('chunk' in m)) return onEngine(m);
    const buf = parts.get(m.chunk) ?? [];
    buf[m.i] = m.data;
    if (m.i < m.n - 1) { parts.set(m.chunk, buf); return; }
    parts.delete(m.chunk);
    onEngine(JSON.parse(buf.join('')) as EngineMessage);
  });
  port.onDisconnect.addListener(() => {
    const message = chrome.runtime.lastError?.message ?? 'Engine stopped';
    if (native === port) native = null;
    parts.clear();
    for (const [id, page] of waiting) post(page, { id, ok: false, error: { code: 'engine_down', message } });
    waiting.clear();
    for (const [id, done] of own) done({ id, ok: false, error: { code: 'internal', message } });
    own.clear();
  });
  return port;
}

function call<M extends RpcMethod>(method: M): Promise<RpcResult<M>> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    own.set(id, (m) => (m.ok ? resolve(m.result as RpcResult<M>) : reject(new Error(m.error.message))));
    engine().postMessage({ id, method });
  });
}

function post(page: chrome.runtime.Port, m: unknown): void {
  try { page.postMessage(m); } catch { pages.delete(page); }
}

function onEngine(m: EngineMessage): void {
  if ('event' in m) {
    for (const p of pages) post(p, m);
    if (m.event === 'update.available') { available = m.data as UpdateStatus; void announce(available); void step(); }
    if (m.event === 'files.changed') void syncFiles().catch(() => {});
    if (m.event === 'calendar.due') void remind(m.data as EngineEvents['calendar.due']);
    if (m.event === 'mail.new') void arrived(m.data as EngineEvents['mail.new']);
    return;
  }
  const mine = own.get(m.id);
  if (mine) { own.delete(m.id); mine(m); return; }
  const page = waiting.get(m.id);
  waiting.delete(m.id);
  if (page) post(page, m);
  void step();
}

// ---------- New mail: sound, red badge, notification ----------
/** The app is the active tab of the window in front. */
async function looking(): Promise<boolean> {
  const tabs = await chrome.runtime.getContexts({ contextTypes: ['TAB' as chrome.runtime.ContextType] });
  const focused = await chrome.windows.getLastFocused({ populate: true }).catch(() => null);
  return !!focused?.focused && tabs.some((t) => focused.tabs?.some((x) => x.active && x.id === t.tabId));
}

/** One at a time, so that two accounts receiving together are both counted. */
let counting: Promise<unknown> = Promise.resolve();
async function arrived(n: EngineEvents['mail.new']): Promise<void> {
  const { prefs } = await chrome.storage.local.get<{ prefs?: { notifications?: boolean; sound?: boolean; lang?: string } }>('prefs');
  if (prefs?.sound !== false) void playSound();
  if (await looking()) return;
  counting = counting.then(async () => {
    const { fresh = 0 } = await chrome.storage.local.get<{ fresh?: number }>('fresh');
    await chrome.storage.local.set({ fresh: fresh + n.count });
  }).catch(() => {});
  if (prefs?.notifications !== false) await notify(n, prefs?.lang === 'en');
}

/** `fresh` = mail that arrived since the user last looked; the app page resets it. */
async function badge(fresh: number): Promise<void> {
  await chrome.action.setBadgeBackgroundColor({ color: '#d92d20' });
  await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  await chrome.action.setBadgeText({ text: !fresh ? '' : fresh > 99 ? '99+' : String(fresh) });
}
chrome.storage.onChanged.addListener((c) => { if (c.fresh) void badge(Number(c.fresh.newValue) || 0); });
void chrome.storage.local.get<{ fresh?: number }>('fresh').then(({ fresh = 0 }) => badge(fresh));

let playing = false;
async function playSound(): Promise<void> {
  if (playing) return;
  playing = true;
  try {
    const done = new Promise<void>((resolve) => {
      const heard = (m: unknown) => { if ((m as { chimed?: string })?.chimed) { chrome.runtime.onMessage.removeListener(heard); resolve(); } };
      chrome.runtime.onMessage.addListener(heard);
      setTimeout(() => heard({ chimed: 'late' }), 5000);
    });
    await chrome.offscreen.createDocument({ url: 'sound.html', reasons: ['AUDIO_PLAYBACK' as chrome.offscreen.Reason], justification: 'New mail sound' });
    await done;
    await chrome.offscreen.closeDocument();
  } catch { /* mail matters more than its sound */ } finally { playing = false; }
}

async function notify(n: EngineEvents['mail.new'], en: boolean): Promise<void> {
  await chrome.notifications.create(`mail-${Date.now()}`, {
    // SI-Mail has its own sound, with its own switch.
    type: 'basic', silent: true, iconUrl: 'icons/icon128.png',
    title: n.latest?.from || (en ? 'New mail' : 'بريد جديد'),
    message: n.latest?.subject || (en ? `${n.count} new messages` : `${n.count} رسائل جديدة`),
  });
}

/** Stays on screen until dismissed: a reminder that vanishes after five seconds is no reminder. */
async function remind(e: EngineEvents['calendar.due']): Promise<void> {
  const { prefs } = await chrome.storage.local.get<{ prefs?: { sound?: boolean; lang?: string } }>('prefs');
  if (prefs?.sound !== false) void playSound();
  const when = new Date(e.start).toLocaleString(prefs?.lang === 'en' ? 'en-GB' : 'ar-EG-u-ca-gregory-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', ...(e.allDay ? {} : { hour: 'numeric', minute: '2-digit' }) });
  await chrome.notifications.create(`event-${Date.now()}-${Math.random()}`, {
    type: 'basic', silent: true, requireInteraction: true, iconUrl: 'icons/icon128.png', title: `⏰ ${e.title}`, message: [when, e.place].filter(Boolean).join(' · '),
  });
}

/** One notification per version, and only when the update will not simply happen by itself. */
async function announce(s: UpdateStatus): Promise<void> {
  const { prefs, announced } = await chrome.storage.local.get<{ prefs?: { lang?: string; autoUpdate?: boolean }; announced?: string }>(['prefs', 'announced']);
  if (!s.latest || announced === s.latest || (s.canInstall && prefs?.autoUpdate !== false)) return;
  await chrome.storage.local.set({ announced: s.latest });
  const en = prefs?.lang === 'en';
  await chrome.notifications.create('update', {
    type: 'basic', iconUrl: 'icons/icon128.png', title: en ? `SI-Mail ${s.latest} is available` : `الإصدار ${s.latest} من SI-Mail متاح`,
    message: s.mandatory ? (en ? 'This update is required.' : 'هذا التحديث إجباري.') : (en ? 'Open the app to update.' : 'افتح التطبيق للتحديث.'),
  });
}

/** After an update reloads the extension, bring back the tab that the reload closed. */
async function reopen(): Promise<void> {
  const { reopen: r } = await chrome.storage.local.get<{ reopen?: Reopen }>('reopen');
  if (!r) return;
  await chrome.storage.local.remove('reopen');
  if (Date.now() - r.at > 60_000) return;
  // Back where it was, on the same message, without pulling the user away from what they are doing.
  const url = `${APP}#resume`;
  await chrome.tabs.create({ url, active: r.active, windowId: r.windowId, index: r.index }).catch(() => chrome.tabs.create({ url, active: r.active }));
}

// ---------- Automatic updates ----------
const SAME_VERSION_AGAIN_MS = 6 * 3_600_000;
let available: UpdateStatus | null = null;
/** New files are on disk; only the reload is left. */
let reloadDue = false;
let stepping = false;

/** Nobody is looking at the app or writing in it, and no request (such as sending) is under way. */
const quiet = () => !waiting.size && !own.size && [...pages].every((p) => idlePages.has(p));

async function step(): Promise<void> {
  if (stepping || !(available || reloadDue) || !quiet()) return;
  stepping = true;
  try {
    const { prefs, tried } = await chrome.storage.local.get<{ prefs?: { autoUpdate?: boolean }; tried?: { version: string; at: number } }>(['prefs', 'tried']);
    if (!reloadDue && available) {
      if (prefs?.autoUpdate === false || !available.canInstall) return;
      // Covers failures as well as a faulty release: never the same version in a tight loop.
      if (tried?.version === available.latest && Date.now() - tried!.at < SAME_VERSION_AGAIN_MS) return;
      const s = available;
      await chrome.storage.local.set({ tried: { version: s.latest!, at: Date.now() } });
      try { await call('update.install'); } catch (e) { await chrome.storage.local.set({ updateFailed: s.latest }); throw e; }
      await chrome.storage.local.remove('updateFailed');
      await chrome.storage.local.set({ updated: { version: s.latest!, notes: s.notes } satisfies Updated });
      available = null;
      reloadDue = true;
    }
    // The download takes a while; the user may have come back meanwhile.
    if (reloadDue && quiet()) {
      const [ctx] = await chrome.runtime.getContexts({ contextTypes: ['TAB' as chrome.runtime.ContextType] });
      if (ctx) {
        const tab = await chrome.tabs.get(ctx.tabId).catch(() => null);
        await chrome.storage.local.set({ reopen: { at: Date.now(), active: tab?.active ?? false, windowId: tab?.windowId, index: tab?.index } satisfies Reopen });
      }
      chrome.runtime.reload();
    }
  } catch { /* the banner in the app still offers the update by hand */ } finally { stepping = false; }
}

/** Files replaced from another browser, or by a reinstall, take effect after one reload. */
async function syncFiles(): Promise<void> {
  const i = await call('engine.info');
  const { reloadedFor } = await chrome.storage.local.get<{ reloadedFor?: string }>('reloadedFor');
  if (!i.extensionVersion || i.extensionVersion === chrome.runtime.getManifest().version || reloadedFor === i.extensionVersion) return;
  await chrome.storage.local.set({ reloadedFor: i.extensionVersion });
  reloadDue = true;
  void step();
}

async function openApp(): Promise<void> {
  const [tab] = await chrome.runtime.getContexts({ contextTypes: ['TAB' as chrome.runtime.ContextType] });
  if (!tab) { await chrome.tabs.create({ url: APP }); return; }
  await chrome.tabs.update(tab.tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

chrome.runtime.onConnect.addListener((page) => {
  if (page.sender?.id !== chrome.runtime.id) return page.disconnect();
  pages.add(page);
  page.onDisconnect.addListener(() => {
    pages.delete(page);
    idlePages.delete(page);
    for (const [id, p] of waiting) if (p === page) waiting.delete(id);
    void step();
  });
  page.onMessage.addListener((req: RpcRequest | { idle: boolean }) => {
    if ('idle' in req) {
      if (req.idle) { idlePages.add(page); void step(); } else idlePages.delete(page);
      return;
    }
    waiting.set(req.id, page);
    engine().postMessage(req);
  });
});
chrome.action.onClicked.addListener(() => void openApp());
chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  // The app, open or about to open, goes to the calendar when it sees this.
  if (id.startsWith('event-')) void chrome.storage.local.set({ showCalendar: Date.now() });
  void openApp();
});
void reopen();
// An open native port keeps the worker alive, so new-mail notifications work with the app tab closed.
chrome.runtime.onStartup.addListener(() => { engine(); });
// Brings the engine back if it stopped, for example because an installer replaced it.
void chrome.alarms.create('engine', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => { engine(); });
chrome.runtime.onInstalled.addListener(({ reason }) => {
  engine();
  // Shows a new user that adding the folder worked, and where to go next.
  if (reason === 'install') void openApp();
});
