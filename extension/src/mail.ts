/** Pure helpers for message content: sanitising, quoting, addresses, building outgoing mail. */
import DOMPurify from 'dompurify';
import type { AccountConfig, Address, MessageFull, OutgoingMessage } from '../../shared/types.ts';
import { longDate, t } from './i18n.ts';

const FORBID_TAGS = ['form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'svg', 'math', 'audio', 'video', 'dialog'];

const reader = DOMPurify(window);
reader.addHook('afterSanitizeAttributes', (n) => {
  if (n.tagName === 'A' || n.tagName === 'AREA') {
    const href = n.getAttribute('href') ?? '';
    if (!/^(https?:|mailto:|tel:)/i.test(href.trim())) n.removeAttribute('href');
    else { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer'); n.setAttribute('title', href); }
  }
});
// DOMPurify tests every attribute it does not know against this, so the last two alternatives (its own defaults)
// must stay: they let through values that are not URLs with a scheme, such as dir="rtl" or width="600".
const URI = /^(?:(?:https?|mailto|tel|cid):|data:image\/|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

export const cleanHtml = (html: string): string =>
  reader.sanitize(html, { FORBID_TAGS, FORCE_BODY: true, ALLOWED_URI_REGEXP: URI });

/** For HTML placed in the app's own document (the editor): no stylesheets, and remote images are parked, not loaded. */
export function cleanForEditor(html: string): string {
  const frag = new DOMParser().parseFromString(reader.sanitize(html, {
    FORBID_TAGS: [...FORBID_TAGS, 'style'], FORBID_ATTR: ['class', 'id', 'srcset', 'background', 'poster'], ALLOWED_URI_REGEXP: URI,
  }), 'text/html');
  for (const el of frag.querySelectorAll<HTMLElement>('[style]')) {
    // Read back what the browser parsed, so CSS escapes such as u\72l() cannot hide a URL.
    for (const name of [...el.style]) if (name.startsWith('--') || name === 'position') el.style.removeProperty(name);
    const css = el.style.cssText;
    if (/url\(|image-set|src\(|var\(/i.test(css)) el.removeAttribute('style'); else el.setAttribute('style', css);
  }
  for (const img of frag.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('data:')) { img.dataset.siSrc = src; img.removeAttribute('src'); }
  }
  return frag.body.innerHTML;
}

// A serialised style="" attribute writes the quotes inside url() as &quot;.
export const hasRemoteContent = (html: string): boolean => /(?:src|background|srcset|poster)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) || /url\(\s*(?:["']|&quot;)?\s*(?:https?:)?\/\//i.test(html);

/** "//host/picture" takes the scheme of the page around it, which here is the extension's own and leads nowhere. */
const withScheme = (html: string) => html.replace(/((?:src|background|srcset|poster)="\s*|url\(\s*(?:["']|&quot;)?\s*)\/\//gi, '$1https://');

export const hasCid = (html: string, id: string): boolean => {
  for (const m of html.matchAll(/cid:([^"'\s)>]+)/gi)) if (m[1] === id || decodeURIComponentSafe(m[1]!) === id) return true;
  return false;
};
export const replaceCids = (html: string, map: Map<string, string>): string =>
  html.replace(/cid:([^"'\s)>]+)/gi, (all, id: string) => map.get(decodeURIComponentSafe(id)) ?? all);
const decodeURIComponentSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Document shown in the sandboxed frame. Its own CSP is what actually blocks trackers. */
export function frameDoc(html: string, allowRemote: boolean): string {
  if (allowRemote) html = withScheme(html);
  const img = allowRemote ? 'data: https: http:' : 'data:';
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:"><meta name="referrer" content="no-referrer"><style>html,body{height:auto!important;min-height:0!important}html{background:#fff;color:#1b1f23}body{margin:0;padding:2px;font:15px/1.65 'IBM Plex Sans Arabic',system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}blockquote{margin-inline:0;padding-inline-start:12px;border-inline-start:2px solid #d0d7de;color:#57606a}</style></head><body dir="auto">${html}</body></html>`;
}

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const isArabic = (s: string) => /[\u0600-\u06FF]/.test(s);
const letters = (s: string, r: RegExp) => s.match(r)?.length ?? 0;
/** An Arabic sentence that starts with, or contains, some English is still written right to left. */
const direction = (s: string) => (isArabic(s) && letters(s, /[\u0600-\u06FF]/g) * 2 >= letters(s, /[A-Za-z]/g) ? 'rtl' : 'ltr');

const FALLBACK = "'Segoe UI',Tahoma,Arial,sans-serif";
/**
 * Mail carries the name of a typeface, not the typeface. Thmanyah's licence forbids hosting it or sending it along, so
 * it shows where it is installed; elsewhere the openly licensed IBM Plex Sans Arabic is offered, then a system font.
 */
export const MAIL_FONTS = {
  thmanyah: `'thmanyah sans','IBM Plex Sans Arabic',${FALLBACK}`,
  plex: `'IBM Plex Sans Arabic',${FALLBACK}`,
  classic: FALLBACK,
};
/** Outlook for Windows would turn unknown typefaces into Times New Roman, so it gets the system font by name. */
const mailHead = (font: keyof typeof MAIL_FONTS) => (font === 'classic' ? '' : `<!--[if !mso]><!--><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;700&amp;display=swap"><!--<![endif]--><!--[if mso]><style>.si-mail{font-family:${FALLBACK} !important}</style><![endif]-->`);

/** Plain text → paragraphs, each with its own direction so mixed Arabic/English stays readable for the recipient. */
export const textToHtml = (text: string): string =>
  text.split('\n').map((l) => `<div dir="${isArabic(l) ? 'rtl' : 'ltr'}">${esc(l) || '<br>'}</div>`).join('');

export function linkify(text: string): string {
  return esc(text).replace(/https?:\/\/[^\s<>"]+/g, (u) => `<a href="${u}">${u}</a>`);
}

export function bodyHtml(m: MessageFull): string {
  return cleanHtml(m.html ?? `<pre style="font:inherit;margin:0" dir="auto">${linkify(m.text ?? '')}</pre>`);
}

export function plainText(m: MessageFull): string {
  if (m.text?.trim()) return m.text;
  const doc = new DOMParser().parseFromString(m.html ?? '', 'text/html');
  doc.querySelectorAll('style,script').forEach((n) => n.remove());
  doc.querySelectorAll('br,p,div,tr,li,h1,h2,h3').forEach((n) => n.append('\n'));
  return (doc.body.textContent ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();
}

export const emailForAi = (m: MessageFull): string =>
  `From: ${fmt(m.from)}\nTo: ${m.to.map(fmt).join(', ')}${m.cc.length ? `\nCc: ${m.cc.map(fmt).join(', ')}` : ''}\nDate: ${m.date}\nSubject: ${m.subject}${m.attachments.some((a) => !a.inline) ? `\nAttachments: ${m.attachments.filter((a) => !a.inline).map((a) => a.filename).join(', ')}` : ''}\n\n${plainText(m)}`;

// ---------- Addresses ----------
export const fmt = (a: Address) => (a.name ? `${a.name} <${a.address}>` : a.address);
export const label = (a: Address) => a.name || a.address;
export function parseAddress(s: string): Address | null {
  const m = /^\s*(?:"?([^"<]*)"?\s*)?<([^\s@<>]+@[^\s@<>]+)>\s*$/.exec(s) ?? /^\s*()([^\s@<>,;]+@[^\s@<>,;]+)\s*$/.exec(s);
  return m ? { name: (m[1] ?? '').trim(), address: m[2]! } : null;
}
const same = (a: Address, b: Address) => a.address.toLowerCase() === b.address.toLowerCase();
const uniq = (l: Address[]) => l.filter((a, i) => l.findIndex((b) => same(a, b)) === i);

// ---------- Composing ----------
export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward' | 'draft';
export function recipients(mode: ComposeMode, m: MessageFull, me: AccountConfig): { to: Address[]; cc: Address[] } {
  if (mode !== 'reply' && mode !== 'replyAll') return { to: [], cc: [] };
  const mine = (a: Address) => a.address.toLowerCase() === me.email.toLowerCase();
  // Replying to something I sent continues the conversation with its recipients.
  const to = mine(m.from) ? m.to : m.replyTo.length ? m.replyTo : [m.from];
  if (mode === 'reply') return { to: uniq(to), cc: [] };
  const all = uniq([...to, ...m.to.filter((a) => !mine(a))]);
  return { to: all, cc: uniq(m.cc).filter((a) => !mine(a) && !all.some((b) => same(a, b))) };
}

export function replySubject(mode: ComposeMode, subject: string): string {
  if (mode === 'forward') return /^(fwd?|إعادة توجيه)\s*:/i.test(subject) ? subject : `Fwd: ${subject}`;
  if (mode === 'reply' || mode === 'replyAll') return /^(re|رد)\s*:/i.test(subject) ? subject : `Re: ${subject}`;
  return subject;
}

export const QUOTE = 'si-quote';
export function quoteHtml(m: MessageFull): string {
  const row = (k: string, v: string) => (v ? `<div><b>${k}:</b> ${esc(v)}</div>` : '');
  return `<div dir="auto" style="border-top:1px solid #d0d7de;margin-top:16px;padding-top:10px;font-size:13px;color:#57606a">${row(t('من', 'From'), fmt(m.from))}${row(t('التاريخ', 'Date'), longDate(m.date))}${row(t('إلى', 'To'), m.to.map(fmt).join(', '))}${row(t('نسخة', 'Cc'), m.cc.map(fmt).join(', '))}${row(t('الموضوع', 'Subject'), m.subject)}</div><br>${bodyHtml(m)}`;
}

/** Splits a stored draft back into the part the user edits and the quoted original. */
export function splitDraft(html: string): { body: string; quote: string } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const q = doc.querySelector(`.${QUOTE}`);
  q?.remove();
  return { body: doc.body.innerHTML, quote: q?.innerHTML ?? '' };
}

/** Editor DOM + quote → final HTML. Pasted data: images become cid attachments because most clients drop data: URLs. */
export function finalizeHtml(editor: HTMLElement, quote: string, font: keyof typeof MAIL_FONTS): Pick<OutgoingMessage, 'html' | 'text'> & { inline: OutgoingMessage['attachments'] } {
  // An inert document: restoring parked image addresses here must not load them.
  const copy = document.implementation.createHTMLDocument('').importNode(editor, true);
  const inline: OutgoingMessage['attachments'] = [];
  copy.querySelectorAll('img').forEach((img) => {
    if (img.dataset.siSrc) { img.src = img.dataset.siSrc; img.removeAttribute('data-si-src'); }
    const m = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(img.getAttribute('src') ?? '');
    if (!m) return;
    const contentId = `${crypto.randomUUID()}@si-mail`;
    inline.push({ filename: `image-${inline.length + 1}.${m[1]!.split('/')[1]!.replace(/\W.*/, '')}`, mime: m[1]!, base64: m[2]!, contentId });
    img.setAttribute('src', `cid:${contentId}`);
  });
  // Pressing Enter copies the direction of the line above, so it is worked out again from what each line says.
  copy.querySelectorAll('div,p,ul,ol,li,h1,h2,h3').forEach((n) => { if (/\p{L}/u.test(n.textContent ?? '')) n.setAttribute('dir', direction(n.textContent!)); });
  const quoteText = quote ? `\n\n${plainText({ html: quote } as MessageFull)}` : '';
  return {
    html: `<!doctype html><html><head><meta charset="utf-8">${mailHead(font)}</head><body><div class="si-mail" dir="${direction(copy.textContent ?? '')}" style="font-family:${MAIL_FONTS[font]};font-size:16px;line-height:1.75">${copy.innerHTML}</div>${quote ? `<div class="${QUOTE}">${quote}</div>` : ''}</body></html>`,
    text: editor.innerText.replace(/\n{3,}/g, '\n\n').trim() + quoteText, inline,
  };
}

export function download(a: { filename: string; mime: string; base64: string }): void {
  const bytes = Uint8Array.from(atob(a.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const el = Object.assign(document.createElement('a'), { href: url, download: a.filename });
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const fileToBase64 = (f: File): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});
