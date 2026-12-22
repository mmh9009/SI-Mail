import { Search, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n.ts';

export interface Command { label: string; hint?: string; icon: LucideIcon; run: () => void }

/** Ctrl/⌘+K: jump to any folder or action, or search the open folder. */
export function Palette({ commands, onSearch, onClose }: { commands: Command[]; onSearch: (q: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const s = q.trim().toLowerCase();
  const shown: Command[] = [
    ...commands.filter((c) => `${c.label} ${c.hint ?? ''}`.toLowerCase().includes(s)).slice(0, 12),
    ...(s ? [{ label: t(`بحث في البريد عن «${q.trim()}»`, `Search mail for “${q.trim()}”`), icon: Search, run: () => onSearch(q.trim()) }] : []),
  ];
  const go = (c?: Command) => { if (c) { onClose(); c.run(); } };
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <div className="palette-back" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal aria-label={t('الأوامر السريعة', 'Quick commands')}>
        <label><Search size={18} className="muted" /><input autoFocus dir="auto" role="combobox" aria-label={t("أمر أو بحث", "Command or search")} aria-expanded aria-controls="palette-list" aria-activedescendant={`cmd-${at}`} value={q} placeholder={t('اكتب أمرًا أو اسم مجلد أو كلمة للبحث…', 'Type a command, a folder or something to search…')}
          onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, shown.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); go(shown[at]); }
          }} /><kbd>Esc</kbd></label>
        <div role="listbox" id="palette-list" ref={list}>{shown.map((c, i) => <div role="option" id={`cmd-${i}`} key={i} aria-selected={i === at} onPointerMove={() => setAt(i)} onClick={() => go(c)}><c.icon size={18} /><span className="grow ellipsis"><bdi>{c.label}</bdi></span>{c.hint && <small dir="ltr">{c.hint}</small>}</div>)}</div>
      </div>
    </div>
  );
}
