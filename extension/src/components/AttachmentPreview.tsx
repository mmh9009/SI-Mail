import { Download, File, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { AttachmentData, AttachmentInfo } from '../../../shared/types.ts';
import { fileSize, t } from '../i18n.ts';
import { attachmentBytes, download } from '../mail.ts';
import { errorText, rpc } from '../rpc.ts';
import { Btn, Empty, Spinner } from './ui.tsx';

const PdfPreview = lazy(() => import('./PdfPreview.tsx'));
const TEXT_LIMIT = 256 * 1024;

const mediaTypes: Record<string, string> = {
  avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif', jpeg: 'image/jpeg', jpg: 'image/jpeg',
  png: 'image/png', webp: 'image/webp', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
  flac: 'audio/flac', oga: 'audio/ogg', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  mov: 'video/quicktime', ogv: 'video/ogg',
};
const safeMedia = new Set(Object.values(mediaTypes));

function previewType(file: AttachmentInfo): string | undefined {
  const ext = file.filename.split('.').pop()?.toLowerCase() ?? '';
  const mime = file.mime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'application/pdf' || ext === 'pdf') return 'application/pdf';
  if (safeMedia.has(mime)) return mime;
  if (Object.hasOwn(mediaTypes, ext)) return mediaTypes[ext];
  if (mime.startsWith('text/') || /^(txt|csv|tsv|md|json|xml|log|html?|ics|vcf)$/u.test(ext)) return 'text/plain';
}

function TextPreview({ bytes, mime }: { bytes: Uint8Array; mime: string }) {
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(mime)?.[1];
  let decoder = new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8');
  if (charset) try { decoder = new TextDecoder(charset); } catch { /* Unknown charset: keep the default. */ }
  const truncated = bytes.length > TEXT_LIMIT;
  return <>
    {truncated && <p className="note">{t('تُعرض بداية الملف فقط.', 'The preview shows the start of this file.')}</p>}
    <pre dir="auto" tabIndex={0}>{decoder.decode(bytes.subarray(0, TEXT_LIMIT), { stream: truncated })}</pre>
  </>;
}

function MediaPreview({ bytes, type, name }: { bytes: Uint8Array<ArrayBuffer>; type: string; name: string }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(new Blob([bytes], { type }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [bytes, type]);
  if (failed) return <p className="error" role="alert">{t('تعذّر عرض هذا الملف في المتصفح.', 'This browser could not display the file.')}</p>;
  if (!url) return <Spinner />;
  const fail = () => setFailed(true);
  if (type.startsWith('image/')) return <img src={url} alt={name} onError={fail} />;
  if (type.startsWith('audio/')) return <audio controls src={url} onError={fail} aria-label={name} />;
  return <video controls playsInline src={url} onError={fail} aria-label={name} />;
}

interface Props { accountId: string; folderId: string; messageId: string; file: AttachmentInfo; onClose: () => void }

export function AttachmentPreview({ accountId, folderId, messageId, file, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const type = previewType(file);
  const [data, setData] = useState<AttachmentData>();
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer>>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fetch = useCallback(() => rpc('mail.attachment', { accountId, folderId, id: messageId, attachmentId: file.id }), [accountId, folderId, messageId, file.id]);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (!type) return;
    let live = true;
    void fetch().then((value) => {
      if (!live) return;
      setData(value);
      setBytes(attachmentBytes(value.base64));
    }).catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [fetch, type]);

  const save = async () => {
    setSaving(true);
    try { download(data ?? await fetch()); } catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };

  return <dialog className="attachment-preview" ref={dialog} aria-labelledby={titleId} onClose={onClose}>
    <header className="row">
      <div className="grow">
        <h2 id={titleId} dir="auto">{file.filename}</h2>
        <small dir="ltr">{fileSize(file.size)}</small>
      </div>
      <Btn icon={Download} busy={saving} disabled={!!type && !bytes && !error} onClick={() => void save()}>{t('تنزيل', 'Download')}</Btn>
      <Btn icon={X} title={t('إغلاق المعاينة', 'Close preview')} autoFocus onClick={() => dialog.current?.close()} />
    </header>
    <div className="attachment-content">
      {error && <p className="error" role="alert">{error}</p>}
      {!type ? <Empty icon={File}>{t('المعاينة غير متوفرة لهذا النوع من الملفات.', 'Preview is unavailable for this file type.')}</Empty>
        : bytes ? type === 'application/pdf' ? <Suspense fallback={<Spinner />}><PdfPreview bytes={bytes} /></Suspense>
          : type === 'text/plain' ? <TextPreview bytes={bytes} mime={data?.mime ?? file.mime} />
          : <MediaPreview bytes={bytes} type={type} name={file.filename} />
        : !error && <Spinner />}
    </div>
  </dialog>;
}
