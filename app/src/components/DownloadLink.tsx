import { useState, type ReactNode } from 'react';
import { useToast } from './ui';

/**
 * iPhone and iPad (also iPadOS, which reports itself as a Mac with touch). There, a download
 * link opens the file full screen; in the installed app that screen has no Back button, so
 * the person is stuck. On those devices files go through the share sheet instead
 * (Save to Files, Print, Mail, AirDrop…).
 */
export function isAppleTouch() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function canShareFile(file: File) {
  try {
    return typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

function nameFrom(res: Response, fallback: string) {
  const cd = res.headers.get('content-disposition') ?? '';
  const star = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) return decodeURIComponent(star[1]);
  return cd.match(/filename="([^"]+)"/i)?.[1] ?? fallback;
}

async function fetchFile(href: string, fallbackName: string): Promise<File> {
  const res = await fetch(href, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('The file could not be loaded. Try again.');
  const blob = await res.blob();
  return new File([blob], nameFrom(res, fallbackName), { type: blob.type || 'application/octet-stream' });
}

/** Starts a normal browser download of a URL (desktop and Android). */
export function startDownload(href: string, fileName?: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName ?? '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * A Download link that never strands an iPhone on a bare file: there it fetches the file and
 * opens the share sheet. Everywhere else it is an ordinary download link.
 * `before` runs first (e.g. save unsaved changes); returning false cancels.
 */
export function DownloadLink({
  href,
  fileName,
  className,
  children,
  before,
  testId,
}: {
  href: string;
  fileName?: string;
  className?: string;
  children: ReactNode;
  before?: () => Promise<boolean>;
  testId?: string;
}) {
  const toast = useToast();
  const [ready, setReady] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const share = async (file: File) => {
    try {
      await navigator.share({ files: [file] });
      setReady(null);
    } catch (err) {
      const name = (err as Error).name;
      if (name === 'AbortError') return setReady(null); // closed the share sheet
      if (name === 'NotAllowedError') {
        // Loading took too long for the phone to count it as part of the tap.
        setReady(file);
        toast('The file is ready. Tap Download again.');
        return;
      }
      toast((err as Error).message || 'The file could not be shared.', 'error');
    }
  };

  return (
    <a
      href={href}
      download={fileName ?? ''}
      className={className}
      data-testid={testId}
      aria-busy={busy || undefined}
      onClick={async (e) => {
        const apple = isAppleTouch();
        if (!apple && !before) return; // plain download
        e.preventDefault();
        if (busy) return;
        if (apple && ready) return void share(ready);
        setBusy(true);
        try {
          if (before && !(await before())) return;
          if (!apple) return startDownload(href, fileName);
          const file = await fetchFile(href, fileName ?? 'download');
          if (!canShareFile(file)) {
            // Very old iOS without file sharing: open it in a new tab, which has its own Done button.
            window.open(URL.createObjectURL(file), '_blank');
            return;
          }
          await share(file);
        } catch (err) {
          toast((err as Error).message, 'error');
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? 'Preparing…' : ready ? 'Download now' : children}
    </a>
  );
}
