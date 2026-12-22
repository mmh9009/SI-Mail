import { Undo2 } from 'lucide-react';
import { t } from '../i18n.ts';
import { Btn } from './ui.tsx';

const TOP = 'M13 11H47C47 27 35 33 32 42H28C25 33 13 27 13 11Z';
const BOTTOM = 'M28 42H32C35 51 47 57 47 73H13C13 57 25 51 28 42Z';

/** The wait before a message leaves. `left` is in seconds; 0 means it is on its way. */
export function UndoSend({ left, seconds, onUndo }: { left: number; seconds: number; onUndo: () => void }) {
  const going = left === 0, last = left > 0 && left <= 3;
  return (
    <div className={`undo-send ${last ? 'last' : ''} ${going ? 'going' : ''}`} role="region" aria-label={t('إرسال الرسالة', 'Sending the message')}
      style={{ '--wait': `${seconds}s`, '--ticks': seconds } as React.CSSProperties}>
      <svg className="hg" viewBox="0 0 60 84" width="46" height="64" aria-hidden="true">
        <clipPath id="hg-top"><path d={TOP} /></clipPath>
        <clipPath id="hg-bottom"><path d={BOTTOM} /></clipPath>
        <path className="glass" d={TOP} /><path className="glass" d={BOTTOM} />
        <g clipPath="url(#hg-top)"><path className="sand drain" d="M0 17Q30 23 60 17V44H0Z" /></g>
        <g clipPath="url(#hg-bottom)"><path className="sand fill" d="M0 73 30 54 60 73V84H0Z" /></g>
        {!going && <><path className="stream" d="M30 40V72" /><circle className="grain" cx="27" cy="68" r="1.3" /><circle className="grain two" cx="33" cy="68" r="1.3" /></>}
        <rect className="cap" x="7" y="3" width="46" height="8" rx="4" /><rect className="cap" x="7" y="73" width="46" height="8" rx="4" />
      </svg>
      <div className="grow">
        <b role="status">{going ? t('انطلقت رسالتك…', 'Your message is off…')
          : last ? t('آخر فرصة للتراجع!', 'Last chance to take it back!') : t('رسالتك تستعد للإقلاع', 'Your message is getting ready to fly')}</b>
        <div className="track" aria-hidden="true">
          <i />
          <svg viewBox="-2 -2 38 34" width="24" height="22"><path d="M0 12 34 0 22 30 16 19Z" fill="var(--accent)" /><path d="M16 19 34 0 11 16Z" fill="var(--coral)" /></svg>
        </div>
      </div>
      {!going && <><em key={left} aria-hidden="true">{left}</em><Btn icon={Undo2} onClick={onUndo}>{t('تراجع', 'Undo')}</Btn></>}
    </div>
  );
}
