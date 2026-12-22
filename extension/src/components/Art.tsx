/** Flat, hand-drawn scenes and the small celebration after sending. Decorative only: hidden from screen readers. */
import { useEffect, useState } from 'react';

export type DayPart = 'morning' | 'afternoon' | 'night';
export function dayPart(): DayPart {
  const h = new Date().getHours();
  return h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 18 ? 'afternoon' : 'night';
}

const Plane = () => <g><path d="M0 12 34 0 22 30 16 19Z" fill="#fff" /><path d="M16 19 34 0 11 16Z" fill="#cfe7e4" /></g>;

/** The sky of the greeting card: it follows the time of day. */
export function Sky({ part }: { part: DayPart }) {
  return (
    <svg className="sky" viewBox="0 0 270 160" aria-hidden="true">
      {part === 'night'
        ? <>
          <path className="bob" d="M206 22a30 30 0 1 0 28 40 24 24 0 0 1-28-40Z" fill="#ffe3a6" />
          {[[40, 30], [96, 16], [150, 46], [250, 20], [128, 96], [238, 116]].map(([x, y], i) =>
            <path key={i} className="twinkle" style={{ animationDelay: `${i * 0.45}s` }} d={`M${x} ${y! - 5}l1.6 3.4 3.4 1.6-3.4 1.6-1.6 3.4-1.6-3.4-3.4-1.6 3.4-1.6Z`} fill="#fff" />)}
        </>
        : <g transform={part === 'morning' ? 'translate(214 52)' : 'translate(214 40)'}>
          <g className="turn">{Array.from({ length: 8 }, (_, i) => <rect key={i} x="-2" y="-40" width="4" height="10" rx="2" fill={part === 'morning' ? '#ffd27a' : '#ffa25e'} transform={`rotate(${i * 45})`} />)}</g>
          <circle r="22" fill={part === 'morning' ? '#ffd27a' : '#ffa25e'} />
        </g>}
      <g className="drift" fill="#ffffff" opacity=".16"><rect x="132" y="70" width="70" height="18" rx="9" /><circle cx="156" cy="70" r="13" /><circle cx="176" cy="73" r="9" /></g>
      <path className="trail" d="M8 138C62 150 74 74 126 100s74 8 92-22" fill="none" stroke="#ff765a" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="2 9" />
      <g className="fly"><g transform="translate(212 50)"><Plane /></g></g>
      <g className="bob slow"><g transform="translate(46 62) rotate(-9)"><rect width="52" height="36" rx="7" fill="#fff" /><path d="M5 6 26 21 47 6" fill="none" stroke="#0a7870" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" /><circle cx="50" cy="2" r="8" fill="#ff765a" /></g></g>
    </svg>
  );
}

/** Shown when nothing is waiting to be read. */
export function AllClear() {
  return (
    <svg width="120" height="96" viewBox="0 0 120 96" aria-hidden="true">
      <circle cx="60" cy="50" r="42" fill="var(--accent-soft)" />
      <g className="bob"><rect x="33" y="32" width="54" height="38" rx="8" fill="var(--accent)" /><path d="M39 39 60 54 81 39" fill="none" stroke="var(--panel)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /></g>
      <g className="pop"><circle cx="88" cy="30" r="14" fill="var(--coral)" /><path className="draw" d="M81.500 30.500l4.500 4.500 8.500-9" fill="none" stroke="#fff" strokeWidth="3.500" strokeLinecap="round" strokeLinejoin="round" /></g>
      {[[14, 30], [104, 62], [24, 78]].map(([x, y], i) => <circle key={i} className="twinkle" style={{ animationDelay: `${i * 0.5}s` }} cx={x} cy={y} r="3.500" fill="var(--coral)" />)}
    </svg>
  );
}

const BITS = ['#ff765a', '#0e8a80', '#ffc857', '#5a60d0', '#b34a80'];
/** A paper plane and a few confetti pieces each time a message leaves. */
export function SentFlight() {
  const [run, setRun] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const go = () => { setRun((n) => n + 1); clearTimeout(timer); timer = setTimeout(() => setRun(0), 1700); };
    window.addEventListener('si-sent', go);
    return () => { clearTimeout(timer); window.removeEventListener('si-sent', go); };
  }, []);
  if (!run) return null;
  return (
    <div className="flight" key={run} aria-hidden="true">
      {Array.from({ length: 18 }, (_, i) => <i key={i} style={{ background: BITS[i % BITS.length], '--x': `${Math.cos(i * 0.349) * (90 + (i % 3) * 45)}px`, '--y': `${Math.sin(i * 0.349) * (90 + (i % 3) * 45)}px` } as React.CSSProperties} />)}
      <svg width="96" height="86" viewBox="-2 -2 38 34"><path d="M0 12 34 0 22 30 16 19Z" fill="#0a7870" /><path d="M16 19 34 0 11 16Z" fill="#ff765a" /></svg>
    </div>
  );
}
