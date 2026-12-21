import { useEffect, useRef, useState } from 'react';
import { Modal, Spinner } from './ui';
import { DownloadLink } from './DownloadLink';

/** Renders PDFs with pdf.js (works the same on iPhone, Android and desktop) and images directly. */
function PdfPages({ url }: { url: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pages, setPages] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
        pdfjs.GlobalWorkerOptions.workerSrc = worker;
        const doc = await pdfjs.getDocument({ url, withCredentials: true }).promise;
        if (cancelled) return;
        const container = ref.current!;
        container.innerHTML = '';
        const count = Math.min(doc.numPages, 50);
        const width = container.clientWidth || 600;
        for (let i = 1; i <= count; i++) {
          const page = await doc.getPage(i);
          if (cancelled) return;
          const base = page.getViewport({ scale: 1 });
          const scale = (width / base.width) * Math.min(window.devicePixelRatio || 1, 2);
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.style.width = '100%';
          canvas.className = 'mb-3 rounded border border-slate-200 bg-white shadow-sm';
          canvas.setAttribute('aria-label', `Page ${i}`);
          container.appendChild(canvas);
          await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
        }
        setPages(doc.numPages);
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);

  return (
    <div>
      {status === 'loading' && <Spinner label="Loading PDF…" />}
      {status === 'error' && <p className="text-sm text-red-700">This PDF could not be shown. Use Download instead.</p>}
      <div ref={ref} data-testid="pdf-pages" data-pages={pages} />
    </div>
  );
}

/** Any PDF the app serves, shown inside the app with Close and Download (so a phone never gets stuck on a bare PDF). */
export function PdfPreview({ url, title, downloadUrl, onClose }: { url: string; title: string; downloadUrl: string; onClose: () => void }) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" onClick={onClose} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-50">
            Close
          </button>
          <DownloadLink href={downloadUrl} className="inline-flex items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white">
            Download
          </DownloadLink>
        </>
      }
    >
      <PdfPages url={url} />
    </Modal>
  );
}

export function DocPreview({ doc, onClose }: { doc: { id: number; fileName: string; mimeType: string }; onClose: () => void }) {
  const url = `/api/documents/${doc.id}/file`;
  return (
    <Modal
      title={doc.fileName}
      onClose={onClose}
      wide
      footer={
        <DownloadLink href={`${url}?download=1`} fileName={doc.fileName} className="inline-flex items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white">
          Download
        </DownloadLink>
      }
    >
      {doc.mimeType === 'application/pdf' ? (
        <PdfPages url={url} />
      ) : doc.mimeType.startsWith('image/') ? (
        <img src={url} alt={doc.fileName} data-testid="image-preview" className="mx-auto max-h-[70dvh] rounded" />
      ) : (
        <p className="text-sm text-slate-600">This file type can't be previewed. Use Download.</p>
      )}
    </Modal>
  );
}
