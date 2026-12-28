import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, PasswordException } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { t } from '../i18n.ts';
import { Btn, Spinner } from './ui.tsx';

GlobalWorkerOptions.workerSrc = workerUrl;

export default function PdfPreview({ bytes }: { bytes: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [readyPage, setReadyPage] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    const assets = new URL('./pdfjs/', document.baseURI).href;
    // Render only onto a canvas. PDF actions, links, and document scripts have no UI.
    const loading = getDocument({
      data: bytes.slice(), cMapUrl: `${assets}cmaps/`, standardFontDataUrl: `${assets}standard_fonts/`,
      iccUrl: `${assets}iccs/`, wasmUrl: `${assets}wasm/`, useWasm: false,
    });
    void loading.promise.then((doc) => { if (live) setPdf(doc); }).catch((e) => {
      if (live) setError(e instanceof PasswordException
        ? t('ملف PDF محمي بكلمة مرور.', 'This PDF is password-protected.')
        : t('تعذّر معاينة ملف PDF.', 'The PDF could not be previewed.'));
    });
    return () => { live = false; void loading.destroy().catch(() => {}); };
  }, [bytes]);

  useEffect(() => {
    if (!pdf) return;
    let live = true;
    let render: RenderTask | undefined;
    setReadyPage(0);
    setError('');
    content.current?.scrollTo(0, 0);
    void pdf.getPage(page).then(async (current) => {
      const target = canvas.current;
      if (!live || !target) return;
      const size = current.getViewport({ scale: 1 });
      const viewport = current.getViewport({ scale: Math.min(2.5, 1920 / size.width, 2560 / size.height) });
      target.width = Math.max(1, Math.floor(viewport.width));
      target.height = Math.max(1, Math.floor(viewport.height));
      render = current.render({ canvas: target, viewport });
      await render.promise;
      if (live) setReadyPage(page);
    }).catch(() => {
      if (live) setError(t('تعذّر عرض هذه الصفحة من ملف PDF.', 'This page of the PDF could not be displayed.'));
    });
    return () => { live = false; render?.cancel(); };
  }, [pdf, page]);

  const pageLabel = t(`الصفحة ${page} من ${pdf?.numPages ?? 0}`, `Page ${page} of ${pdf?.numPages ?? 0}`);
  return <div className="pdf-preview">
    {pdf && pdf.numPages > 1 && <div className="row pdf-controls">
      <Btn disabled={page === 1} onClick={() => setPage(page - 1)}>{t('السابق', 'Previous')}</Btn>
      <span aria-live="polite">{pageLabel}</span>
      <Btn disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}>{t('التالي', 'Next')}</Btn>
    </div>}
    <div className="pdf-page" ref={content} tabIndex={0}>
      {error ? <p className="error" role="alert">{error}</p> : readyPage !== page && <Spinner />}
      <canvas ref={canvas} role="img" aria-label={pageLabel} hidden={readyPage !== page} />
    </div>
  </div>;
}
