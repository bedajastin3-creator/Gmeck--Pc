import React, { useState, useEffect, useCallback } from 'react';
import { X, ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';

export interface LightboxImageItem {
  url: string;
  caption?: string;
}

interface FullScreenImageLightboxProps {
  images: LightboxImageItem[];
  initialIndex?: number;
  onClose: () => void;
}

export const FullScreenImageLightbox: React.FC<FullScreenImageLightboxProps> = ({
  images,
  initialIndex = 0,
  onClose,
}) => {
  const safeInitial = Math.max(0, Math.min(initialIndex, Math.max(0, images.length - 1)));
  const [currentIndex, setCurrentIndex] = useState(safeInitial);
  const [isZoomed, setIsZoomed] = useState(false);

  useEffect(() => {
    setCurrentIndex(safeInitial);
    setIsZoomed(false);
  }, [safeInitial, images]);

  const totalImages = images.length;

  const handleNext = useCallback(() => {
    if (totalImages <= 1) return;
    setCurrentIndex(prev => (prev + 1) % totalImages);
    setIsZoomed(false);
  }, [totalImages]);

  const handlePrev = useCallback(() => {
    if (totalImages <= 1) return;
    setCurrentIndex(prev => (prev - 1 + totalImages) % totalImages);
    setIsZoomed(false);
  }, [totalImages]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight') {
        handleNext();
      } else if (e.key === 'ArrowLeft') {
        handlePrev();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleNext, handlePrev, onClose]);

  if (totalImages === 0) return null;

  const current = images[currentIndex] || images[0];

  return (
    <div
      id="fullscreen-image-lightbox"
      className="fixed inset-0 z-[70] bg-slate-950/95 backdrop-blur-md flex flex-col select-none"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 bg-slate-950/80 border-b border-slate-800/80">
        <div className="min-w-0 flex-1">
          <div className="text-xs sm:text-sm font-semibold text-white truncate">
            {current.caption || `Picha ${currentIndex + 1}`}
          </div>
          <div className="text-[11px] font-mono text-slate-400">
            {currentIndex + 1} / {totalImages}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsZoomed(z => !z)}
            className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 transition"
            title={isZoomed ? 'Punguza ukubwa (Zoom Out)' : 'Kuza picha (Zoom In)'}
          >
            {isZoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg bg-slate-900 hover:bg-rose-600/80 border border-slate-700 text-slate-200 hover:text-white transition"
            title="Funga (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Image Stage */}
      <div
        className="relative flex-1 flex items-center justify-center p-4 sm:p-8 overflow-auto"
        onClick={e => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <img
          src={current.url}
          alt={current.caption || `Picha ${currentIndex + 1}`}
          referrerPolicy="no-referrer"
          onClick={() => setIsZoomed(z => !z)}
          className={`max-h-[78vh] max-w-full object-contain rounded-xl shadow-2xl transition-transform duration-200 ${
            isZoomed ? 'scale-150 cursor-zoom-out' : 'cursor-zoom-in'
          }`}
        />

        {totalImages > 1 && (
          <>
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Picha iliyopita"
              className="fixed left-3 sm:left-5 top-1/2 -translate-y-1/2 p-3 rounded-full bg-slate-900/90 hover:bg-emerald-600 text-white border border-slate-700 shadow-2xl transition"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label="Picha inayofuata"
              className="fixed right-3 sm:right-5 top-1/2 -translate-y-1/2 p-3 rounded-full bg-slate-900/90 hover:bg-emerald-600 text-white border border-slate-700 shadow-2xl transition"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </>
        )}
      </div>

      {/* Thumbnail Strip */}
      {totalImages > 1 && (
        <div className="px-4 py-3 bg-slate-950/90 border-t border-slate-800/80 flex items-center justify-center gap-2.5 overflow-x-auto">
          {images.map((img, idx) => (
            <button
              key={`${img.url}-${idx}`}
              type="button"
              onClick={() => {
                setCurrentIndex(idx);
                setIsZoomed(false);
              }}
              className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-lg overflow-hidden border-2 shrink-0 transition ${
                currentIndex === idx
                  ? 'border-emerald-400 ring-2 ring-emerald-500/40 scale-105'
                  : 'border-slate-800 opacity-60 hover:opacity-100'
              }`}
            >
              <img
                src={img.url}
                alt={img.caption || `Thumbnail ${idx + 1}`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
