import React, { useEffect, useState } from 'react';
import { Clapperboard, X } from 'lucide-react';
import { api } from '../api/client';
import type { ProjectDetail, ScreenOrientation } from '@manju/shared';
import { cn } from '../utils/format';

interface CreateProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectDetail) => void;
  initialVisualStyle?: string;
}

export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({
  open,
  onClose,
  onCreated,
  initialVisualStyle,
}) => {
  const [name, setName] = useState('');
  const [seasonTitle, setSeasonTitle] = useState('第一季');
  const [targetEpisodes, setTargetEpisodes] = useState(60);
  const [visualStyle, setVisualStyle] = useState('暗黑国风 3D 漫剧');
  const [orientation, setOrientation] = useState<ScreenOrientation>('landscape');
  const [template, setTemplate] = useState<'standard' | 'blank'>('standard');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialVisualStyle) {
      setVisualStyle(initialVisualStyle);
    }
    setError(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, initialVisualStyle]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请输入剧名');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const project = await api.createProject({
        name: name.trim(),
        seasonTitle: seasonTitle.trim() || '第一季',
        targetEpisodes: Math.max(1, Math.min(999, Number(targetEpisodes) || 60)),
        visualStyle: visualStyle.trim() || '电影感 3D 漫剧',
        orientation,
        template,
      });
      setName('');
      onCreated(project);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建项目失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="新建漫剧项目"
    >
      <div
        className="animate-cinema-in w-full max-w-lg rounded-xl border border-white/[0.1] bg-[#181920] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E5A93C]/15 text-[#E5A93C]">
              <Clapperboard className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">新建漫剧项目</h2>
              <p className="text-[13px] text-zinc-300">初始化目录骨架、状态账本与规则库</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">剧名 *</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：长生讨债人"
              className="w-full rounded-lg border border-white/10 bg-[#0D0E12] px-3 py-2 text-sm text-zinc-100 outline-none transition focus:border-[#E5A93C]/60"
              autoFocus
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">首季名称</label>
              <input
                type="text"
                value={seasonTitle}
                onChange={(e) => setSeasonTitle(e.target.value)}
                placeholder="第一季"
                className="w-full rounded-lg border border-white/10 bg-[#0D0E12] px-3 py-2 text-sm text-zinc-100 outline-none transition focus:border-[#E5A93C]/60"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">目标集数</label>
              <input
                type="number"
                min={1}
                max={999}
                value={targetEpisodes}
                onChange={(e) => setTargetEpisodes(Number(e.target.value))}
                className="w-full rounded-lg border border-white/10 bg-[#0D0E12] px-3 py-2 font-mono text-sm tabular-nums text-zinc-100 outline-none transition focus:border-[#E5A93C]/60"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">视觉风格</label>
            <input
              type="text"
              value={visualStyle}
              onChange={(e) => setVisualStyle(e.target.value)}
              placeholder="暗黑国风 3D 漫剧 / 赛博废土 / 仙侠轻喜剧"
              className="w-full rounded-lg border border-white/10 bg-[#0D0E12] px-3 py-2 text-sm text-zinc-100 outline-none transition focus:border-[#E5A93C]/60"
            />
          </div>

          <div>
            <label className="mb-2 block text-xs font-medium text-zinc-300">成片画幅方向</label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setOrientation('landscape')}
                className={cn(
                  'flex items-center gap-3 rounded-lg border p-3 text-left transition',
                  orientation === 'landscape'
                    ? 'border-[#38BDF8]/65 bg-[#38BDF8]/10 text-zinc-100'
                    : 'border-white/[0.08] bg-[#0D0E12] text-zinc-300 hover:border-white/20'
                )}
              >
                <span
                  className={cn(
                    'flex h-7 w-10 shrink-0 items-center justify-center rounded border font-mono text-xs',
                    orientation === 'landscape'
                      ? 'border-[#38BDF8]/70 bg-[#38BDF8]/15 text-[#BAE6FD]'
                      : 'border-white/20 bg-white/[0.04] text-zinc-400'
                  )}
                >
                  16:9
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold">横屏漫剧</div>
                  <div className="text-xs text-zinc-400">1920×1080 宽银幕</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setOrientation('portrait')}
                className={cn(
                  'flex items-center gap-3 rounded-lg border p-3 text-left transition',
                  orientation === 'portrait'
                    ? 'border-[#C084FC]/65 bg-[#C084FC]/10 text-zinc-100'
                    : 'border-white/[0.08] bg-[#0D0E12] text-zinc-300 hover:border-white/20'
                )}
              >
                <span
                  className={cn(
                    'flex h-9 w-7 shrink-0 items-center justify-center rounded border font-mono text-xs',
                    orientation === 'portrait'
                      ? 'border-[#C084FC]/70 bg-[#C084FC]/15 text-[#E9D5FF]'
                      : 'border-white/20 bg-white/[0.04] text-zinc-400'
                  )}
                >
                  9:16
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold">竖屏短剧</div>
                  <div className="text-xs text-zinc-400">1080×1920 竖屏流</div>
                </div>
              </button>
            </div>
          </div>

          <div>
            <label className="mb-2 block text-xs font-medium text-zinc-300">项目骨架模板</label>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setTemplate('standard')}
                className={cn(
                  'rounded-lg border p-3 text-left transition',
                  template === 'standard'
                    ? 'border-[#E5A93C]/60 bg-[#E5A93C]/10'
                    : 'border-white/[0.08] bg-[#0D0E12] hover:border-white/20'
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-zinc-100">通用漫剧规则骨架</span>
                  <span
                    className={cn(
                      'h-3 w-3 rounded-full border',
                      template === 'standard'
                        ? 'border-[#E5A93C] bg-[#E5A93C]'
                        : 'border-zinc-500'
                    )}
                  />
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-zinc-300">
                  含 8 份审片/卡秒/分镜铁律、状态账本与 EP01 模板。
                </p>
              </button>

              <button
                type="button"
                onClick={() => setTemplate('blank')}
                className={cn(
                  'rounded-lg border p-3 text-left transition',
                  template === 'blank'
                    ? 'border-[#E5A93C]/60 bg-[#E5A93C]/10'
                    : 'border-white/[0.1] bg-[#0D0E12] hover:border-white/25'
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-zinc-100">极简空白骨架</span>
                  <span
                    className={cn(
                      'h-3 w-3 rounded-full border',
                      template === 'blank'
                        ? 'border-[#E5A93C] bg-[#E5A93C]'
                        : 'border-zinc-500'
                    )}
                  />
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-zinc-300">
                  仅创建最小目录与空账本，适合自定义规则体系。
                </p>
              </button>
            </div>
          </div>

          {error && (
            <p className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#09090B] transition hover:brightness-110 disabled:opacity-60"
            >
              {submitting ? '正在创建…' : '创建并进入片场'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
