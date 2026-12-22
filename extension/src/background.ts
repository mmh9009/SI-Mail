/// Service worker: owns the single native-messaging connection and relays it to every open app tab.
import { HOST_NAME, type ChunkFrame, type EngineEvents, type EngineMessage, type RpcRequest, type UpdateStatus } from '../../shared/types.ts';

const APP = 'app.html';
const pages = new Set<chrome.runtime.Port>();
const waiting = new Map<string, chrome.runtime.Port>();
const parts = new Map<string, string[]>();
let native: chrome.runtime.Port | null = null;

function engine(): chrome.runtime.Port {
  if (native) return native;
  const port = chrome.runtime.connectNative(HOST_NAME);
  native = port;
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
  });
  return port;
}

function post(page: chrome.runtime.Port, m: unknown): void {
  try { page.postMessage(m); } catch { pages.delete(page); }
}

function onEngine(m: EngineMessage): void {
  if ('event' in m) {
    for (const p of pages) post(p, m);
    if (m.event === 'update.available') void announce(m.data as UpdateStatus);
    if (m.event === 'mail.new') void notify(m.data as EngineEvents['mail.new']);
    return;
  }
  const page = waiting.get(m.id);
  waiting.delete(m.id);
  if (page) post(page, m);
}

async function notify(n: EngineEvents['mail.new']): Promise<void> {
  const { prefs } = await chrome.storage.local.get<{ prefs?: { notifications?: boolean; lang?: string } }>('prefs');
  if (prefs?.notifications === false) return;
  const tabs = await chrome.runtime.getContexts({ contextTypes: ['TAB' as chrome.runtime.ContextType] });
  const focused = await chrome.windows.getLastFocused({ populate: true }).catch(() => null);
  if (focused?.focused && tabs.some((t) => focused.tabs?.some((x) => x.active && x.id === t.tabId))) return;
  const en = prefs?.lang === 'en';
  await chrome.notifications.create(`mail-${Date.now()}`, {
    type: 'basic', iconUrl: 'icons/icon128.png',
    title: n.latest?.from || (en ? 'New mail' : 'بريد جديد'),
    message: n.latest?.subject || (en ? `${n.count} new messages` : `${n.count} رسائل جديدة`),
  });
}

/** One notification per version; the app itself keeps showing its own banner. */
async function announce(s: UpdateStatus): Promise<void> {
  const { prefs, announced } = await chrome.storage.local.get<{ prefs?: { lang?: string }; announced?: string }>(['prefs', 'announced']);
  if (!s.latest || announced === s.latest) return;
  await chrome.storage.local.set({ announced: s.latest });
  const en = prefs?.lang === 'en';
  await chrome.notifications.create('update', {
    type: 'basic', iconUrl: 'icons/icon128.png', title: en ? `SI-Mail ${s.latest} is available` : `الإصدار ${s.latest} من SI-Mail متاح`,
    message: s.mandatory ? (en ? 'This update is required.' : 'هذا التحديث إجباري.') : (en ? 'Open the app to update.' : 'افتح التطبيق للتحديث.'),
  });
}

/** After an update reloads the extension, bring back the tab that the reload closed. */
async function reopen(): Promise<void> {
  const { reopen: at } = await chrome.storage.local.get<{ reopen?: number }>('reopen');
  if (!at) return;
  await chrome.storage.local.remove('reopen');
  if (Date.now() - at < 60_000) await openApp();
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
    for (const [id, p] of waiting) if (p === page) waiting.delete(id);
  });
  page.onMessage.addListener((req: RpcRequest) => {
    waiting.set(req.id, page);
    engine().postMessage(req);
  });
});
chrome.action.onClicked.addListener(() => void openApp());
chrome.notifications.onClicked.addListener((id) => { chrome.notifications.clear(id); void openApp(); });
void reopen();
// An open native port keeps the worker alive, so new-mail notifications work with the app tab closed.
chrome.runtime.onStartup.addListener(() => { engine(); });
chrome.runtime.onInstalled.addListener(() => { engine(); });
