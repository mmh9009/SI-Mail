import { LoaderCircle, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Address } from '../../../shared/types.ts';
import { suggest } from '../contacts.ts';
import { t } from '../i18n.ts';
import { label, parseAddress } from '../mail.ts';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; busy?: boolean; variant?: 'primary' | 'ghost' | 'danger' | 'ai' | 'ai-go' };
export function Btn({ icon: Icon, busy, variant, children, className = '', disabled, title, ...p }: BtnProps) {
  return (
    <button type="button" {...p} disabled={disabled || busy} className={`btn ${variant ?? ''} ${children ? '' : 'icon'} ${className}`} data-tooltip={p['aria-expanded'] ? undefined : title} aria-label={p['aria-label'] ?? (children ? undefined : title)}>
      {busy ? <LoaderCircle className="spin" size={17} /> : Icon && <Icon size={17} />}{children}
    </button>
  );
}

export function Tooltips() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; above: boolean } | null>(null);
  useEffect(() => {
    let anchor: HTMLElement | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => { clearTimeout(timer); anchor = undefined; setTip(null); };
    const enter = (e: PointerEvent | FocusEvent) => {
      const el = (e.target as Element).closest<HTMLElement>('[data-tooltip]');
      if (!el || el === anchor || (e instanceof PointerEvent ? e.pointerType === 'touch' : !el.matches(':focus-visible'))) return;
      hide();
      anchor = el;
      timer = setTimeout(() => {
        const text = el.dataset.tooltip;
        if (!text || !el.isConnected || !el.getClientRects().length) return;
        const r = el.getBoundingClientRect();
        const above = r.bottom > window.innerHeight - 76 && r.top > 76;
        setTip({ text, x: r.left + r.width / 2, y: above ? r.top - 7 : r.bottom + 7, above });
      }, e instanceof PointerEvent ? 280 : 0);
    };
    const leave = (e: PointerEvent | FocusEvent) => { if (anchor?.contains(e.target as Node) && !anchor.contains(e.relatedTarget as Node)) hide(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    document.addEventListener('pointerover', enter);
    document.addEventListener('pointerout', leave);
    document.addEventListener('focusin', enter);
    document.addEventListener('focusout', leave);
    document.addEventListener('pointerdown', hide);
    document.addEventListener('keydown', key);
    document.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerover', enter);
      document.removeEventListener('pointerout', leave);
      document.removeEventListener('focusin', enter);
      document.removeEventListener('focusout', leave);
      document.removeEventListener('pointerdown', hide);
      document.removeEventListener('keydown', key);
      document.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, []);
  return tip && createPortal(<span className={`tooltip ${tip.above ? 'above' : ''}`} style={{ left: `clamp(102px, ${tip.x}px, calc(100vw - 102px))`, top: tip.y }} aria-hidden>{tip.text}</span>, document.body);
}

export const Spinner = () => <div className="center"><LoaderCircle className="spin" size={24} /></div>;
export const Skeleton = ({ rows = 7 }: { rows?: number }) => <div role="status" aria-label={t('جاري التحميل', 'Loading')}>{Array.from({ length: rows }, (_, i) => <div className="bone" key={i}><i /><div><i style={{ width: `${45 + (i * 17) % 30}%` }} /><i style={{ width: `${70 + (i * 13) % 28}%` }} /></div></div>)}</div>;
export const Empty = ({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) => <div className="center empty"><Icon strokeWidth={1.6} /><p>{children}</p></div>;

export function Avatar({ a }: { a: Address }) {
  const s = label(a).replace(/^[^\p{L}\p{N}]+/u, '') || '?';
  const hue = [...a.address].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return <span className="avatar" style={{ '--h': hue } as React.CSSProperties} aria-hidden>{[...s][0]!.toUpperCase()}</span>;
}

export interface MenuItem { label: string; onPick: () => void; depth?: number }
export function Menu({ icon, title, items, labeled }: { icon: LucideIcon; title: string; items: MenuItem[]; labeled?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  return (
    <div className="menu-wrap" ref={ref}>
      <Btn icon={icon} variant="ghost" title={labeled ? undefined : title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{labeled ? title : undefined}</Btn>
      {open && <div className="menu" role="menu">{items.map((i, k) => (
        <button key={k} role="menuitem" style={{ paddingInlineStart: 12 + (i.depth ?? 0) * 14 }} onClick={() => { setOpen(false); i.onPick(); }}>{i.label}</button>
      ))}</div>}
    </div>
  );
}

export function Field({ label: l, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="field"><span>{l}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function AddressInput({ value, onChange, name, autoFocus }: { value: Address[]; onChange: (v: Address[]) => void; name: string; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  /** Suggestion chosen with the arrow keys; null until the user moves. */
  const [moved, setActive] = useState<number | null>(null);
  const options = suggest(text).filter((o) => !value.some((v) => v.address === o.address));
  // A complete typed address always wins over a suggestion that merely contains it.
  const active = moved ?? (parseAddress(text) ? -1 : 0);
  const add = (list: (Address | null)[]) => {
    const ok = list.filter((a): a is Address => !!a);
    if (ok.length) onChange([...value, ...ok.filter((a) => !value.some((v) => v.address.toLowerCase() === a.address.toLowerCase()))]);
    return ok.length;
  };
  /** Turns complete addresses into chips and leaves anything unreadable in the box for the user to fix. */
  const commit = (s: string) => {
    const bits = s.split(/[,;\n،]+/).map((x) => x.trim()).filter(Boolean);
    add(bits.map(parseAddress));
    setText(bits.filter((b) => !parseAddress(b)).join(', '));
  };
  const pick = (a: Address) => { add([a]); setText(''); setActive(null); };
  return (
    <div className="addr">
      {value.map((a) => <span className="chip" key={a.address} title={a.address}>{label(a)}<button type="button" aria-label={t('إزالة', 'Remove')} onClick={() => onChange(value.filter((v) => v !== a))}>×</button></span>)}
      <input dir="auto" aria-label={name} value={text} autoFocus={autoFocus} data-invalid={!!text && !options.length && !parseAddress(text) || undefined}
        onChange={(e) => { setActive(null); if (/[,;،]$/.test(e.target.value)) commit(e.target.value); else setText(e.target.value); }}
        onPaste={(e) => { const s = e.clipboardData.getData('text'); if (/[,;\n]/.test(s)) { e.preventDefault(); commit(text + s); } }}
        onBlur={() => commit(text)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); if (options[active]) pick(options[active]); else commit(text); }
          else if (e.key === 'Tab' && options[active]) { e.preventDefault(); pick(options[active]); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, options.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
          else if (e.key === 'Backspace' && !text) onChange(value.slice(0, -1));
        }} />
      {!!options.length && <div className="menu suggest">{options.map((o, i) => (
        <button type="button" key={o.address} className={i === active ? 'on' : ''} onPointerDown={(e) => { e.preventDefault(); pick(o); }}><b>{o.name || o.address}</b> {o.name && <small dir="ltr">{o.address}</small>}</button>
      ))}</div>}
    </div>
  );
}
