import type { AiTask, EngineEvents, EngineMessage, ErrorCode, RpcMethod, RpcParams, RpcResult } from '../../shared/types.ts';
import { t } from './i18n.ts';

type Code = ErrorCode | 'engine_down';
export class RpcError extends Error {
  code: Code;
  constructor(code: Code, message: string) { super(message); this.code = code; }
}

type Pending = { resolve: (v: never) => void; reject: (e: RpcError) => void };
const pending = new Map<string, Pending>();
const listeners = new Map<string, Set<(d: never) => void>>();
let port: chrome.runtime.Port | null = null;

let idle = false;
/** Tells the service worker whether reloading the extension now would interrupt anyone. */
export function setIdle(value: boolean): void {
  if (idle === value) return;
  idle = value;
  if (port) port.postMessage({ idle }); else connect();
}

function connect(): chrome.runtime.Port {
  if (port) return port;
  const p = chrome.runtime.connect({ name: 'app' });
  port = p;
  p.postMessage({ idle });
  p.onMessage.addListener((m: EngineMessage) => {
    if ('event' in m) { listeners.get(m.event)?.forEach((fn) => fn(m.data as never)); return; }
    const w = pending.get(m.id);
    pending.delete(m.id);
    if (!w) return;
    if (m.ok) w.resolve(m.result as never); else w.reject(new RpcError(m.error.code, m.error.message));
  });
  p.onDisconnect.addListener(() => {
    if (port === p) port = null;
    for (const w of pending.values()) w.reject(new RpcError('engine_down', 'Connection lost'));
    pending.clear();
  });
  return p;
}

export function rpc<M extends RpcMethod>(method: M, ...[params]: RpcParams<M> extends undefined ? [] : [RpcParams<M>]): Promise<RpcResult<M>> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    pending.set(id, { resolve, reject });
    connect().postMessage({ id, method, params });
  });
}

export function on<E extends keyof EngineEvents>(event: E, fn: (d: EngineEvents[E]) => void): () => void {
  const set = listeners.get(event) ?? new Set();
  listeners.set(event, set.add(fn as never));
  return () => set.delete(fn as never);
}

/** Runs an AI task, reporting the accumulated text while it streams. */
export function runAi(task: AiTask, onText: (text: string) => void): { done: Promise<string>; cancel: () => void } {
  const streamId = crypto.randomUUID();
  let text = '';
  const off = on('ai.delta', (d) => { if (d.streamId === streamId) onText(text += d.text); });
  return {
    done: rpc('ai.run', { streamId, task }).then((r) => r.text).finally(off),
    cancel: () => void rpc('ai.cancel', { streamId }).catch(() => {}),
  };
}

export function errorText(e: unknown): string {
  const err = e as RpcError;
  const known: Partial<Record<Code, string>> = {
    auth: t('اسم المستخدم أو كلمة المرور غير صحيحة، أو السيرفر لا يسمح بهذه الطريقة', 'Wrong username or password, or the server does not allow this sign-in method'),
    signin: t('انتهى تسجيل الدخول أو رُفض، سجّل الدخول من جديد', 'The sign-in expired or was refused; sign in again'),
    handshake: t('السيرفر رفض الاتصال الآمن. راجع اسم السيرفر والمنفذ ونوع التشفير', 'The server refused the secure connection. Check the server name, port and encryption type'),
    network: t('تعذّر الاتصال بالسيرفر', 'Could not reach the server'),
    tls: t('شهادة أمان السيرفر غير موثوقة', 'The server certificate is not trusted'),
    not_found: t('العنصر غير موجود، ربما نُقل أو حُذف', 'Not found; it may have been moved or deleted'),
    ai_key: t('مفتاح الذكاء الاصطناعي غير موجود أو غير صحيح، راجع الإعدادات', 'The AI key is missing or wrong; check Settings'),
    ai: t('خطأ من خدمة الذكاء الاصطناعي', 'AI service error'),
    engine_down: t('محرّك البريد غير متصل', 'The mail engine is not connected'),
  };
  const head = known[err?.code];
  return head ? `${head}${err.message ? ` (${err.message.slice(0, 200)})` : ''}` : err?.message ?? String(e);
}
