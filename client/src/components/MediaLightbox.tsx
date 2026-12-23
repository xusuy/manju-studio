import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Maximize2,
  Minimize2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

export interface LightboxMedia {
  kind: 'image' | 'video' | 'audio' | 'pdf';
  url: string;
  title: string;
  subtitle?: string;
  relPath?: string;
}

interface MediaLightboxProps {
  media: LightboxMedia | null;
  onClose: () => void;
}

export const MediaLightbox: React.FC<MediaLightboxProps> = ({ media, onClose }) => {
  const [zoomed, setZoomed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [videoError, setVideoError] = useState(false);

  useEffect(() => {
    setZoomed(false);
    setMuted(false);
    setVideoError(false);
  }, [media?.url]);

  useEffect(() => {
    if (!media) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [media, onClose]);

  if (!media) return null;

  return (
    <div
      className="fixed inset-0 z-[110] flex flex-col bg-[#09090B]/92 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={media.title}
    >
      {/* Top toolbar */}
      <div
        className="flex shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#111216]/85 px-5 py-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium text-zinc-100">{media.title}</h3>
          {(media.subtitle || media.relPath) && (
            <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-400">
              {media.subtitle ?? media.relPath}
            </p>
          )}
        </div>
        <div className="ml-4 flex items-center gap-2">
          {media.kind === 'image' && (
            <button
              type="button"
              onClick={() => setZoomed((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-zinc-200 transition hover:bg-white/10"
            >
              {zoomed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              {zoomed ? '适应窗口' : '放大查看'}
            </button>
          )}
          {media.kind === 'video' && !videoError && (
            <button
              type="button"
              onClick={() => setMuted((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-zinc-200 transition hover:bg-white/10"
            >
              {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              {muted ? '已静音' : '有声播放'}
            </button>
          )}
          <a
            href={media.url}
            download
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-zinc-200 transition hover:bg-white/10"
          >
            <Download className="h-3.5 w-3.5" />
            下载
          </a>
          <a
            href={media.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-zinc-200 transition hover:bg-white/10"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            新窗口
          </a>
          <button
            type="button"
            onClick={onClose}
            className="ml-1 rounded-md border border-white/10 bg-white/[0.06] p-1.5 text-zinc-300 transition hover:bg-white/15 hover:text-white"
            aria-label="关闭灯箱"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Media viewport */}
      <div
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {media.kind === 'image' && (
          <img
            src={media.url}
            alt={media.title}
            onClick={() => setZoomed((v) => !v)}
            className={
              zoomed
                ? 'max-w-none cursor-zoom-out rounded-md border border-white/10 shadow-2xl'
                : 'max-h-[82vh] max-w-[90vw] cursor-zoom-in rounded-md border border-white/10 object-contain shadow-2xl transition-transform duration-200'
            }
          />
        )}

        {media.kind === 'video' &&
          (videoError ? (
            <div className="max-w-md rounded-xl border border-[#E5A93C]/35 bg-[#181920] p-6 text-center shadow-cinema-card">
              <AlertTriangle className="mx-auto h-9 w-9 text-[#E5A93C]" />
              <h4 className="mt-3 text-sm font-medium text-zinc-100">浏览器未能解码此视频</h4>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                当前视频可能采用了浏览器不支持的编码（如 HEVC/H.265 或特殊音轨）。请下载到本地或在新窗口中用系统播放器打开。
              </p>
              <div className="mt-4 flex items-center justify-center gap-2.5">
                <a
                  href={media.url}
                  download
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3.5 py-2 text-xs font-medium text-[#09090B] transition hover:brightness-110"
                >
                  <Download className="h-3.5 w-3.5" />
                  下载到本地
                </a>
                <a
                  href={media.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.04] px-3.5 py-2 text-xs text-zinc-200 transition hover:bg-white/10"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  外部打开
                </a>
              </div>
            </div>
          ) : (
            <video
              src={media.url}
              controls
              autoPlay
              muted={muted}
              playsInline
              onError={() => setVideoError(true)}
              className="max-h-[82vh] max-w-[90vw] rounded-lg border border-white/10 bg-black shadow-2xl"
            />
          ))}

        {media.kind === 'audio' && (
          <div className="w-full max-w-lg rounded-xl border border-white/10 bg-[#181920] p-6 shadow-cinema-card">
            <p className="text-sm font-medium text-zinc-100">{media.title}</p>
            {media.relPath && (
              <p className="mt-1 truncate font-mono text-[11px] text-zinc-400">{media.relPath}</p>
            )}
            <audio src={media.url} controls autoPlay className="mt-5 w-full" />
          </div>
        )}

        {media.kind === 'pdf' && (
          <div className="w-full max-w-4xl rounded-xl border border-white/10 bg-[#181920] p-4 shadow-cinema-card">
            <iframe
              src={media.url}
              title={media.title}
              className="h-[75vh] w-full rounded-md border border-white/10 bg-white"
            />
          </div>
        )}
      </div>
    </div>
  );
};
