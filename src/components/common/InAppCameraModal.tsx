// src/components/common/InAppCameraModal.tsx
import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  X,
  RefreshCw,
  Upload,
  Trash2,
  AlertTriangle,
  CheckCircle,
  Loader2,
} from 'lucide-react';

export interface CameraCapturedPhoto {
  file: File;
  previewUrl: string;
  sizeKb: number;
}

interface ExistingPhotoPreview {
  id: string;
  previewUrl: string;
  sizeKb: number;
}

interface InAppCameraModalProps {
  isOpen: boolean;
  productName?: string;
  maxPhotos: number;
  existingPhotos: ExistingPhotoPreview[];
  onCapture: (captured: CameraCapturedPhoto) => void;
  onRemovePhoto: (photoId: string) => void;
  onFallbackFilePick: (files: FileList) => void;
  onClose: () => void;
}

const formatSizeKb = (sizeKb: number): string => {
  if (sizeKb >= 1024) return `${(sizeKb / 1024).toFixed(1)} MB`;
  return `${sizeKb} KB`;
};

export const InAppCameraModal: React.FC<InAppCameraModalProps> = ({
  isOpen,
  productName,
  maxPhotos,
  existingPhotos,
  onCapture,
  onRemovePhoto,
  onFallbackFilePick,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      stopStream();
      setCameraError(null);
      return;
    }

    let cancelled = false;
    const startCamera = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        setCameraError('Kamera haipatikani kwenye kivinjari hiki. Chagua faili la picha hapa chini.');
        return;
      }

      stopStream();
      setIsStartingCamera(true);
      setCameraError(null);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        if (!cancelled) {
          setCameraError(
            'Kamera haikuweza kuwashwa (ruhusa imekataliwa au hakuna kamera). Unaweza kupakia picha kutoka kwenye kompyuta.'
          );
        }
      } finally {
        if (!cancelled) {
          setIsStartingCamera(false);
        }
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [isOpen, facingMode]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isLimitReached = existingPhotos.length >= maxPhotos;

  const handleSnapPhoto = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || isLimitReached || isCapturing) {
      return;
    }

    setIsCapturing(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob | null>(resolve =>
        canvas.toBlob(resolve, 'image/jpeg', 0.96)
      );
      if (!blob) return;

      const fileName = `customer_${Date.now()}.jpg`;
      const file = new File([blob], fileName, { type: 'image/jpeg' });
      const previewUrl = URL.createObjectURL(file);
      const sizeKb = Math.max(1, Math.round(file.size / 1024));

      onCapture({ file, previewUrl, sizeKb });
    } finally {
      setIsCapturing(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onFallbackFilePick(e.target.files);
      e.target.value = '';
    }
  };

  return (
    <div
      id="in-app-camera-modal"
      className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-950/90 backdrop-blur-md p-3 sm:p-6 animate-in fade-in duration-150"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 bg-slate-950/90 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
              <Camera className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">
                {productName ? `Piga Picha: ${productName}` : 'Piga Picha ya Bidhaa'}
              </h3>
              <p className="text-[11px] text-slate-400">
                Picha halisi bila kupunguzwa ubora · {existingPhotos.length}/{maxPhotos} zimechukuliwa
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!cameraError && (
              <button
                type="button"
                onClick={() => setFacingMode(prev => (prev === 'environment' ? 'user' : 'environment'))}
                className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white transition"
                title="Badilisha kamera"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg bg-slate-900 hover:bg-rose-600/80 border border-slate-700 text-slate-300 hover:text-white transition"
              title="Funga (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Camera Stage */}
        <div className="relative bg-black flex-1 min-h-[260px] sm:min-h-[340px] flex items-center justify-center overflow-hidden">
          {cameraError ? (
            <div className="p-6 text-center max-w-md space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
                <AlertTriangle className="w-6 h-6 text-amber-400" />
              </div>
              <p className="text-xs sm:text-sm text-slate-200 font-medium">{cameraError}</p>
              <button
                type="button"
                disabled={isLimitReached}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow transition disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                <span>Chagua Picha Kwenye Kompyuta</span>
              </button>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full max-h-[55vh] object-contain"
              />
              {isStartingCamera && (
                <div className="absolute inset-0 bg-slate-950/80 flex flex-col items-center justify-center gap-2 text-slate-300 text-xs">
                  <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                  <span>Inawasha kamera...</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Captured Thumbnails Strip */}
        {existingPhotos.length > 0 && (
          <div className="px-4 py-2.5 bg-slate-950/80 border-t border-slate-800 flex items-center gap-2.5 overflow-x-auto shrink-0">
            {existingPhotos.map((photo, idx) => (
              <div key={photo.id} className="relative shrink-0">
                <img
                  src={photo.previewUrl}
                  alt={`Picha ${idx + 1}`}
                  className="w-14 h-14 rounded-lg object-cover border border-emerald-500/50"
                />
                <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-slate-950/85 text-[9px] font-mono text-emerald-300">
                  {formatSizeKb(photo.sizeKb)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemovePhoto(photo.id)}
                  aria-label={`Ondoa picha ${idx + 1}`}
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center shadow"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Controls Footer */}
        <div className="px-4 sm:px-5 py-3.5 bg-slate-950 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handleFileInputChange}
            className="hidden"
          />

          <button
            type="button"
            disabled={isLimitReached}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold transition disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5 text-blue-400" />
            <span>Pakia Faili</span>
          </button>

          <div className="flex items-center gap-2">
            {!cameraError && (
              <button
                type="button"
                disabled={isStartingCamera || isLimitReached || isCapturing}
                onClick={handleSnapPhoto}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/25 transition active:scale-95 disabled:opacity-50"
              >
                {isCapturing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Camera className="w-4 h-4" />
                )}
                <span>
                  {isLimitReached
                    ? `Imekamilika (${maxPhotos}/${maxPhotos})`
                    : `Piga Picha (${existingPhotos.length}/${maxPhotos})`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition"
            >
              <CheckCircle className="w-4 h-4" />
              <span>Maliza</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
