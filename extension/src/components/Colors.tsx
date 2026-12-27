/** Colour rules of the message list, like conditional formatting in Outlook. */
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { defaultColors } from '../../../shared/colors.ts';
import type { ColorRule } from '../../../shared/types.ts';
import { colorNames } from '../decisions.ts';
import { prefs, savePrefs, t } from '../i18n.ts';
import { Btn } from './ui.tsx';

export function ColorSettings({ onPrefs }: { onPrefs: () => void }) {
  const [list, setList] = useState(prefs.colors);
  const save = (colors: ColorRule[]) => { setList(colors); void savePrefs({ colors }).then(onPrefs); };
  const set = (id: string, patch: Partial<ColorRule>) => save(list.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const move = (i: number, by: number) => { const l = [...list]; l.splice(i + by, 0, ...l.splice(i, 1)); save(l); };
  const add = (kind: 'from' | 'subject') => save([{ id: crypto.randomUUID(), kind, color: kind === 'from' ? '#b8860b' : '#0b7285', on: true, value: '' }, ...list]);
  const names = colorNames();
  return <>
    <h2>{t('ألوان القائمة', 'List colours')}</h2>
    <p className="muted">{t('لوّن الرسائل في القائمة حسب خانة عنوانك أو نوع الرسالة. أول قاعدة تنطبق تلوّن السطر، وباقي القواعد المنطبقة تظهر كنقاط ملونة. اضغط على أي لون فوق القائمة لعرض رسائله فقط.', 'Colour messages by how they are addressed to you or what they are. The first rule that fits colours the row; the others show as dots. Press a colour above the list to see only its messages.')}</p>
    <div className="color-rules">{list.map((c, i) => {
      const [name, hint] = names[c.kind], custom = c.kind === 'from' || c.kind === 'subject';
      return <div className="row color-rule" key={c.id}>
        <input type="checkbox" checked={c.on} aria-label={t(`تفعيل: ${name}`, `Turn on: ${name}`)} onChange={(e) => set(c.id, { on: e.target.checked })} />
        <input type="color" value={c.color} aria-label={t(`لون: ${name}`, `Colour: ${name}`)} onChange={(e) => set(c.id, { color: e.target.value })} />
        <div className="grow"><b>{name}</b>{custom ? <input dir="auto" value={c.value ?? ''} maxLength={300} aria-label={name} placeholder={c.kind === 'from' ? t('اسم أو بريد أو دومين، وافصل بفاصلة', 'Names, addresses or domains, separated by commas') : t('كلمات، وافصل بفاصلة', 'Words, separated by commas')} onChange={(e) => set(c.id, { value: e.target.value })} /> : hint && <div className="muted small">{hint}</div>}</div>
        <Btn icon={ArrowUp} variant="ghost" disabled={!i} title={t('أهم', 'Move up')} onClick={() => move(i, -1)} />
        <Btn icon={ArrowDown} variant="ghost" disabled={i === list.length - 1} title={t('أقل أهمية', 'Move down')} onClick={() => move(i, 1)} />
        {custom && <Btn icon={Trash2} variant="ghost" title={t('حذف القاعدة', 'Delete rule')} onClick={() => save(list.filter((x) => x.id !== c.id))} />}
      </div>;
    })}</div>
    <div className="row wrap"><Btn icon={Plus} onClick={() => add('from')}>{t('لون لمرسل معيّن', 'Colour a sender')}</Btn><Btn icon={Plus} onClick={() => add('subject')}>{t('لون لكلمة في الموضوع', 'Colour a subject word')}</Btn>
      <Btn icon={RotateCcw} variant="ghost" onClick={() => { if (confirm(t('استرجاع الألوان الأصلية وحذف قواعدك؟', 'Restore the original colours and delete your own rules?'))) save(defaultColors()); }}>{t('الألوان الأصلية', 'Restore defaults')}</Btn></div>
  </>;
}
