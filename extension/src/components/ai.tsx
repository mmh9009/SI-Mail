import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiLang, AiTask, Tone } from '../../../shared/types.ts';
import { t } from '../i18n.ts';
import { Check, Copy } from 'lucide-react';
import { errorText, runAi, type RpcError } from '../rpc.ts';
import { Btn } from './ui.tsx';

export function useAi() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancelRef = useRef<(() => void) | null>(null);
  const cancel = useCallback(() => { cancelRef.current?.(); cancelRef.current = null; }, []);
  useEffect(() => cancel, [cancel]);
  /** Resolves with the full text, or null if it failed or was cancelled. */
  const run = useCallback(async (task: AiTask, onText: (s: string) => void): Promise<string | null> => {
    cancel();
    setBusy(true); setError('');
    let live = true;
    const job = runAi(task, (s) => { if (live) onText(s); });
    const stop = () => { live = false; job.cancel(); };
    cancelRef.current = stop;
    try {
      const text = await job.done;
      if (!live) return null;
      onText(text);
      return text;
    } catch (e) {
      if (live && (e as RpcError).code !== 'cancelled') setError(errorText(e));
      return null;
    } finally {
      if (cancelRef.current === stop || !cancelRef.current) { cancelRef.current = null; setBusy(false); }
    }
  }, [cancel]);
  return { busy, error, run, cancel };
}

/** Model output is untrusted plain text: it is only ever rendered as text nodes. */
export function AiText({ text }: { text: string }) {
  return <div className="ai-text">{text.split('\n').filter((l) => l.trim()).map((l, i) => {
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/.exec(l);
    const line = (bullet && !/\d/.test(bullet[0]) ? l.slice(bullet[0].length) : l).replace(/\*\*/g, '');
    const next = /^(الإجراء المطلوب|Action)\s*:/.test(line);
    return <p key={i} dir="auto" className={next ? 'next' : bullet && !/\d/.test(bullet[0]) ? 'li' : ''}>{line}</p>;
  })}</div>;
}

export function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <Btn icon={done ? Check : Copy} variant="ghost" title={t('نسخ', 'Copy')} onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })} />;
}

export function ToneLang({ tone, lang, onTone, onLang }: { tone: Tone; lang: AiLang; onTone: (t: Tone) => void; onLang: (l: AiLang) => void }) {
  return <>
    <select aria-label={t('لغة الرد', 'Language')} value={lang} onChange={(e) => onLang(e.target.value as AiLang)}>
      <option value="auto">{t('اللغة: تلقائي', 'Language: auto')}</option><option value="ar">العربية</option><option value="en">English</option>
    </select>
    <select aria-label={t('الأسلوب', 'Tone')} value={tone} onChange={(e) => onTone(e.target.value as Tone)}>
      <option value="neutral">{t('مهني محايد', 'Neutral')}</option><option value="warm">{t('مهني ودود', 'Warm')}</option>
      <option value="formal">{t('رسمي جدًا', 'Very formal')}</option><option value="firm">{t('حازم ومهذب', 'Firm')}</option>
      <option value="apology">{t('اعتذار', 'Apology')}</option>
    </select>
  </>;
}
