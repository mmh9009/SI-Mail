/** The body and attachments of one message. */
import { Image } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentInfo, MessageFull } from '../../../shared/types.ts';
import { fileSize, prefs, t } from '../i18n.ts';
import { bodyHtml, download, frameDoc, hasCid, hasRemoteContent, parseAddress, replaceCids } from '../mail.ts';
import { errorText, rpc } from '../rpc.ts';
import { Btn } from './ui.tsx';

interface BodyProps { accountId: string; message: MessageFull; onMailto: (address: string) => void; onError: (s: string) => void; frameRef?: React.RefObject<HTMLIFrameElement | null> }

export function Body({ accountId, message: m, onMailto, onError, frameRef }: BodyProps) {
  const own = useRef<HTMLIFrameElement>(null);
  const ref = frameRef ?? own;
  const [remote, setRemote] = useState(prefs.remoteImages);
  const [cids, setCids] = useState(new Map<string, string>());
  const html = useMemo(() => bodyHtml(m), [m.id, m.folderId, m.html, m.text]);
  const blocked = !remote && hasRemoteContent(html);

  useEffect(() => {
    let live = true;
    const used = m.attachments.filter((a) => a.contentId && a.mime.startsWith('image/') && hasCid(html, a.contentId));
    void Promise.all(used.map((a) => rpc('mail.attachment', { accountId, folderId: m.folderId, id: m.id, attachmentId: a.id })
      .then((d) => [a.contentId!, `data:${a.mime.replace(/[^\w/.+-]/g, '')};base64,${d.base64}`] as const)))
      .then((x) => { if (live && x.length) setCids(new Map(x)); }).catch((e) => { if (live) onError(errorText(e)); });
    return () => { live = false; };
  }, [accountId, m.id, html]);

  const onLoad = () => {
    const f = ref.current, doc = f?.contentDocument;
    if (!f || !doc) return;
    const fit = () => { const h = Math.min(doc.documentElement.offsetHeight + 4, 30_000); if (Math.abs(h - f.offsetHeight) > 3) f.style.height = `${h}px`; };
    fit();
    new ResizeObserver(fit).observe(doc.body);
    doc.addEventListener('click', (e) => {
      const href = (e.target as Element).closest?.('a')?.getAttribute('href') ?? '';
      if (!/^mailto:/i.test(href)) return;
      e.preventDefault();
      let to = href.slice(7).split('?')[0]!;
      try { to = decodeURIComponent(to); } catch { /* keep as is */ }
      if (parseAddress(to)) onMailto(to);
    });
  };
  return <>
    {blocked && <div className="note"><Image size={16} /><span className="grow">{t('حُجبت الصور الخارجية لحماية خصوصيتك.', 'Remote images are blocked to protect your privacy.')}</span><Btn onClick={() => setRemote(true)}>{t('عرض الصور', 'Show images')}</Btn></div>}
    {/* No allow-scripts: nothing in an email can execute. allow-same-origin only lets the app measure height and handle mailto. */}
    <iframe ref={ref} className="mail-body" title={t('نص الرسالة', 'Message body')} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals"
      srcDoc={frameDoc(replaceCids(html, cids), remote)} onLoad={onLoad} />
  </>;
}

export function Files({ accountId, message: m, files, onError }: { accountId: string; message: MessageFull; files: AttachmentInfo[]; onError: (s: string) => void }) {
  const [busy, setBusy] = useState('');
  const get = async (a: AttachmentInfo) => {
    setBusy(a.id);
    try { download(await rpc('mail.attachment', { accountId, folderId: m.folderId, id: m.id, attachmentId: a.id })); } catch (e) { onError(errorText(e)); }
    setBusy('');
  };
  return <div className="files">{files.map((a) => (
    <Btn key={a.id} busy={busy === a.id} onClick={() => void get(a)} title={t('تنزيل', 'Download')}>{busy !== a.id && <Ext name={a.filename} />}<span><bdi>{a.filename}</bdi><small dir="ltr">{fileSize(a.size)}</small></span></Btn>
  ))}</div>;
}

const KINDS: [RegExp, string][] = [[/^pdf$/, 'pdf'], [/^(xlsx?|csv|ods)$/, 'sheet'], [/^(docx?|pptx?|txt|rtf)$/, 'doc'], [/^(zip|rar|7z)$/, 'zip']];
function Ext({ name }: { name: string }) {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'file').toLowerCase();
  return <span className={`ext ${KINDS.find(([r]) => r.test(ext))?.[1] ?? ''}`} aria-hidden>{ext.toUpperCase()}</span>;
}
