import { useEffect, useRef, useState } from 'react';
import { errorText } from '../api';
import type { PhotoItem } from '../types';
import { Button, cx, inputClass, useToast } from './ui';

type Shape =
  | { kind: 'circle'; x1: number; y1: number; x2: number; y2: number; color: string }
  | { kind: 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string }
  | { kind: 'text'; x: number; y: number; text: string; color: string };

const COLORS = ['#ef4444', '#facc15', '#ffffff', '#0ea5e9'];
const MAX = 2400;

function draw(ctx: CanvasRenderingContext2D, img: HTMLImageElement, shapes: Shape[], w: number, h: number) {
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const lw = Math.max(3, Math.round(Math.max(w, h) / 220));
  for (const s of shapes) {
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = lw;
    if (s.kind === 'circle') {
      const cx = (s.x1 + s.x2) / 2;
      const cy = (s.y1 + s.y2) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(4, Math.abs(s.x2 - s.x1) / 2), Math.max(4, Math.abs(s.y2 - s.y1) / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (s.kind === 'arrow') {
      const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
      const head = lw * 5;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(s.x2, s.y2);
      ctx.lineTo(s.x2 - head * Math.cos(angle - Math.PI / 7), s.y2 - head * Math.sin(angle - Math.PI / 7));
      ctx.lineTo(s.x2 - head * Math.cos(angle + Math.PI / 7), s.y2 - head * Math.sin(angle + Math.PI / 7));
      ctx.closePath();
      ctx.fill();
    } else {
      const size = Math.max(20, Math.round(Math.max(w, h) / 28));
      ctx.font = `bold ${size}px system-ui, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(2, size / 8);
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.strokeText(s.text, s.x, s.y);
      ctx.fillText(s.text, s.x, s.y);
    }
    ctx.shadowBlur = 0;
  }
}

export function MarkupEditor({ photo, onClose, onSaved }: { photo: PhotoItem; onClose: () => void; onSaved: (p: PhotoItem) => void }) {
  const toast = useToast();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [tool, setTool] = useState<'circle' | 'arrow' | 'text'>('circle');
  const [color, setColor] = useState(COLORS[0]);
  const [text, setText] = useState('');
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
      imgRef.current = img;
      setSize({ w: Math.round(img.naturalWidth * scale), h: Math.round(img.naturalHeight * scale) });
    };
    img.onerror = () => toast('Could not load the photo for mark up', 'error');
    img.src = `/api/photos/${photo.id}/original`;
  }, [photo.id, toast]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !size || !imgRef.current) return;
    draw(c.getContext('2d')!, imgRef.current, draft ? [...shapes, draft] : shapes, size.w, size.h);
  }, [size, shapes, draft]);

  const point = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * size!.w, y: ((e.clientY - r.top) / r.height) * size!.h };
  };

  const onDown = (e: React.PointerEvent) => {
    if (!size) return;
    e.preventDefault();
    const p = point(e);
    if (tool === 'text') {
      if (!text.trim()) {
        toast('Type the text first, then tap where it goes.', 'error');
        return;
      }
      setShapes((s) => [...s, { kind: 'text', x: p.x, y: p.y, text: text.trim(), color }]);
      return;
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDraft({ kind: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y, color });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!draft || draft.kind === 'text') return;
    const p = point(e);
    setDraft({ ...draft, x2: p.x, y2: p.y });
  };
  const onUp = () => {
    if (draft && draft.kind !== 'text' && (Math.abs(draft.x2 - draft.x1) > 4 || Math.abs(draft.y2 - draft.y1) > 4)) setShapes((s) => [...s, draft]);
    setDraft(null);
  };

  const save = async () => {
    const c = canvasRef.current;
    if (!c) return;
    setSaving(true);
    try {
      const blob = await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image'))), 'image/jpeg', 0.92));
      const form = new FormData();
      form.append('file', new File([blob], 'marked-up.jpg', { type: 'image/jpeg' }));
      const res = await fetch(`/api/photos/${photo.id}/markup`, { method: 'POST', body: form, credentials: 'same-origin' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? 'Save failed');
      onSaved(data as PhotoItem);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[55] flex flex-col bg-slate-950" role="dialog" aria-modal="true" aria-label="Mark up photo">
      <div className="flex flex-wrap items-center gap-2 bg-slate-900 px-3 py-2 text-white">
        <div role="group" aria-label="Markup tool" className="flex gap-1">
          {(['circle', 'arrow', 'text'] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tool === t}
              onClick={() => setTool(t)}
              className={cx('rounded-lg px-3 py-1.5 text-sm font-medium capitalize', tool === t ? 'bg-white text-slate-900' : 'bg-white/10')}
            >
              {t}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Color" className="flex gap-1">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Color ${c}`}
              aria-pressed={color === c}
              onClick={() => setColor(c)}
              className={cx('h-7 w-7 rounded-full border-2', color === c ? 'border-white' : 'border-transparent')}
              style={{ background: c }}
            />
          ))}
        </div>
        {tool === 'text' && (
          <input aria-label="Markup text" placeholder="Text, then tap the photo" className={cx(inputClass, 'w-48 py-1 text-slate-900')} value={text} onChange={(e) => setText(e.target.value)} />
        )}
        <div className="ml-auto flex gap-2">
          <Button small variant="ghost" className="text-white hover:bg-white/10" disabled={!shapes.length} onClick={() => setShapes((s) => s.slice(0, -1))}>
            Undo
          </Button>
          <Button small onClick={onClose}>
            Cancel
          </Button>
          <Button small variant="primary" disabled={saving || !shapes.length} onClick={() => void save()}>
            Save copy
          </Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-2">
        {size ? (
          <canvas
            ref={canvasRef}
            width={size.w}
            height={size.h}
            data-testid="markup-canvas"
            aria-label="Photo to mark up"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            className="max-h-full max-w-full touch-none"
            style={{ aspectRatio: `${size.w} / ${size.h}` }}
          />
        ) : (
          <p className="text-sm text-slate-400">Loading photo…</p>
        )}
      </div>
    </div>
  );
}
