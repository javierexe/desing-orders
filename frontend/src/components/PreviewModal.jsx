import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { authenticatedFetch } from '../lib/api';

export default function PreviewModal() {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [url, setUrl] = useState('');
  const [imgSize, setImgSize] = useState({ width: 0, height: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const containerRef = useRef(null);
  const closeBtnRef = useRef(null);
  const previousActiveRef = useRef(null);
  const requestRef = useRef(null);
  const detailRef = useRef(null);

  // Signed URLs expire, so every open or retry requests a fresh one.
  async function load(detail) {
    const { url: originalUrl, storageKey } = detail;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setUrl('');
    setError(false);
    setLoading(true);
    try {
      let nextUrl = originalUrl;
      if (storageKey) {
        const res = await authenticatedFetch(`/api/receipt-image?${new URLSearchParams({ storage_key: storageKey })}`,
          { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        nextUrl = (await res.json()).url;
        if (!nextUrl) throw new Error("URL de comprobante inválida.");
      } else if (nextUrl.startsWith("/") && !nextUrl.startsWith("/api/")) {
        nextUrl = `/api${nextUrl}`;
      }
      if (!controller.signal.aborted) setUrl(nextUrl);
    } catch {
      if (!controller.signal.aborted) showImageError();
    }
  }

  useEffect(() => {
    function handler(e) {
      const detail = e.detail || {};
      if (!detail.url && !detail.storageKey) return;
      detailRef.current = detail;
      setClosing(false);
      // keep reference to previously focused element
      previousActiveRef.current = document.activeElement;
      // open immediately to show loader
      setImgSize({ width: Math.round(window.innerWidth * 0.25), height: Math.round(window.innerHeight * 0.25) });
      setOpen(true);
      load(detail);
    }
    window.addEventListener('open-comprobante-preview', handler);
    return () => {
      window.removeEventListener('open-comprobante-preview', handler);
      requestRef.current?.abort();
    };
  }, []);

  function showImageError() {
    setError(true);
    setLoading(false);
    closeBtnRef.current?.focus();
  }

  function sizeImage({ currentTarget: img }) {
    const ratio = Math.min(1, window.innerWidth * 0.55 / img.naturalWidth, window.innerHeight * 0.55 / img.naturalHeight);
    setImgSize({ width: Math.round(img.naturalWidth * ratio), height: Math.round(img.naturalHeight * ratio) });
    setLoading(false);
    closeBtnRef.current?.focus();
  }

  // key handlers (Escape to close, Tab trap)
  useEffect(() => {
    if (!open) return;
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        doClose();
      } else if (e.key === 'Tab') {
        // focus trap
        const container = containerRef.current;
        if (!container) return;
        const focusable = container.querySelectorAll('a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])');
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  function doClose() {
    requestRef.current?.abort();
    setClosing(true);
    setTimeout(() => {
      setOpen(false);
      setClosing(false);
      setUrl('');
      setImgSize({ width: 0, height: 0 });
      setLoading(true);
      // restore focus
      try { previousActiveRef.current?.focus(); } catch (e) { /* ignore */ }
    }, 200);
  }

  if (!open) return null;

  const modal = (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/70" onClick={() => doClose()}>
      <div
        ref={containerRef}
        className={`relative bg-white rounded shadow-2xl overflow-hidden transform ${closing ? 'animate-scale-out' : 'scale-95 opacity-0 animate-scale-in'}`}
        style={{ width: imgSize.width, height: imgSize.height }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Prominent Close button positioned over image */}
        <button
          ref={closeBtnRef}
          aria-label="Cerrar preview"
          onClick={() => doClose()}
          className="absolute right-3 top-3 z-30 inline-flex items-center gap-2 rounded-full bg-white/90 p-2 md:p-3 shadow-lg hover:bg-white/95 focus:outline-none backdrop-blur-sm"
        >
          <X className="w-5 h-5 text-slate-900" />
          <span className="hidden md:inline text-sm text-slate-900 font-medium">Cerrar</span>
        </button>

        {/* Header with title - preparado para múltiples comprobantes */}
        <div className="absolute left-3 top-3 z-30 bg-white/90 backdrop-blur-sm rounded-lg px-3 py-2 shadow-lg">
          <h3 className="text-sm font-medium text-slate-900">Comprobante de Abono</h3>
        </div>

        <div className="w-full h-full flex items-center justify-center bg-gray-50">{/* Cambio de bg-white a bg-gray-50 */}
          {loading && (
            <div className="flex flex-col items-center gap-3" role="status" aria-live="polite">
              <svg className="animate-spin h-12 w-12 text-sky-600" viewBox="0 0 24 24" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
              </svg>
              <div className="text-sm text-slate-600">Cargando imagen…</div>
            </div>
          )}
          {error && (
            <div className="flex flex-col items-center gap-3 p-4">
              <p role="alert" className="text-sm text-rose-700">No se pudo abrir el comprobante.</p>
              <button type="button" onClick={() => load(detailRef.current)}
                className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-700">
                Reintentar
              </button>
            </div>
          )}
          {url && !error && (
            <img src={url} alt="Comprobante de abono" onLoad={sizeImage} onError={showImageError}
              referrerPolicy="no-referrer" className={`max-h-full max-w-full object-contain ${loading ? "hidden" : ""}`} />
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
