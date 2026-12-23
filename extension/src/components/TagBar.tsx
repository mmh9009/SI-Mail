import { Plus, StickyNote, X } from 'lucide-react';
import { useState } from 'react';
import type { MessageFull, RecordPatch, TicketStatus, TriagePriority } from '../../../shared/types.ts';
import { priorityNames } from '../decisions.ts';
import { t } from '../i18n.ts';
import { recordFor, recordsOf, saveRecord, statusNames, useRecords } from '../records.ts';
import { errorText } from '../rpc.ts';
import { Btn } from './ui.tsx';

/** The owner's own marks on one message. Saved at once, on this computer only. */
export function TagBar({ accountId, m, onError }: { accountId: string; m: MessageFull; onError: (s: string) => void }) {
  useRecords();
  const r = recordFor(accountId, m);
  const [tag, setTag] = useState('');
  const [noting, setNoting] = useState(false);
  const save = (patch: RecordPatch) => void saveRecord(accountId, m, patch).catch((e) => onError(errorText(e)));
  const all = recordsOf(accountId);
  const known = (pick: (x: (typeof all)[number]) => string[]) => [...new Set(all.flatMap(pick).filter(Boolean))];
  const addTag = () => { if (tag.trim()) save({ tags: [...(r?.tags ?? []), tag] }); setTag(''); };
  return (
    <section className="tagbar" aria-label={t('متابعتي لهذه الرسالة', 'My follow-up')}>
      <div className="row">
        <div className="steps" role="group" aria-label={t('الحالة', 'Status')}>{(Object.entries(statusNames()) as [TicketStatus, string][]).map(([k, n]) =>
          <button type="button" key={k} className={`st-${k}`} aria-pressed={r?.status === k} onClick={() => save({ status: r?.status === k ? null : k })}>{n}</button>)}</div>
        <span className="grow" />
        <select aria-label={t('الأهمية', 'Importance')} value={r?.priority ?? ''} onChange={(e) => save({ priority: (e.target.value || null) as TriagePriority | null })}>
          <option value="">{t('الأهمية…', 'Importance…')}</option>{Object.entries(priorityNames()).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
      </div>
      <div className="row">
        {r?.tags.map((x) => <span className="chip" key={x}><bdi>{x}</bdi><button type="button" aria-label={t(`إزالة ${x}`, `Remove ${x}`)} onClick={() => save({ tags: r.tags.filter((y) => y !== x) })}><X size={12} /></button></span>)}
        <input className="tag-new" dir="auto" list="si-tags" value={tag} maxLength={40} aria-label={t('علامة جديدة', 'New tag')} placeholder={t('+ علامة', '+ tag')} onChange={(e) => setTag(e.target.value)} onBlur={addTag} onKeyDown={(e) => { if (e.key === 'Enter') addTag(); }} />
        <datalist id="si-tags">{known((x) => x.tags).map((x) => <option key={x} value={x} />)}</datalist>
        <span className="grow" />
        <input key={r?.who ?? ''} dir="auto" list="si-who" defaultValue={r?.who ?? ''} maxLength={80} aria-label={t('أتابعها مع', 'Following up with')} placeholder={t('أتابعها مع…', 'Following up with…')}
          onBlur={(e) => { if (e.target.value.trim() !== (r?.who ?? '')) save({ who: e.target.value }); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        <datalist id="si-who">{known((x) => [x.who]).map((x) => <option key={x} value={x} />)}</datalist>
        <Btn icon={noting || r?.note ? StickyNote : Plus} variant="ghost" onClick={() => setNoting(!noting)}>{t('ملاحظة', 'Note')}</Btn>
      </div>
      {(noting || r?.note) && <textarea key={r?.key} dir="auto" rows={2} defaultValue={r?.note ?? ''} aria-label={t('ملاحظتي', 'My note')} placeholder={t('ملاحظة تخصك، لا تُرسل لأحد', 'A note for yourself; it is never sent')}
        onBlur={(e) => { if (e.target.value !== (r?.note ?? '')) save({ note: e.target.value }); }} />}
    </section>
  );
}
