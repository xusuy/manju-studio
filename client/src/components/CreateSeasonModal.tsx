import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Layers, Sparkles, X } from 'lucide-react';
import type { ProjectDetail, SeasonBlueprint } from '@manju/shared';
import { api } from '../api/client';
import { cn, pad2 } from '../utils/format';

interface CreateSeasonModalProps {
  open: boolean;
  project: ProjectDetail | null;
  initialBlueprintNumber?: number | null;
  onClose: () => void;
  onCreated: (
    project: ProjectDetail,
    newSeasonId: string,
    newFirstEpisodeId?: string
  ) => void;
}

export const CreateSeasonModal: React.FC<CreateSeasonModalProps> = ({
  open,
  project,
  initialBlueprintNumber,
  onClose,
  onCreated,
}) => {
  const uncreatedBlueprints = useMemo<SeasonBlueprint[]>(() => {
    if (!project?.seasonBlueprints) return [];
    return project.seasonBlueprints.filter((bp) => !bp.alreadyCreated);
  }, [project]);

  const fallbackNextSeasonNumber = useMemo(() => {
    if (!project || project.seasons.length === 0) return 1;
    const maxNum = project.seasons.reduce((acc, s) => Math.max(acc, s.seasonNumber), 0);
    return maxNum + 1;
  }, [project]);

  const [selectedBlueprintNum, setSelectedBlueprintNum] = useState<number | null>(null);
  const [seasonNumber, setSeasonNumber] = useState<number>(fallbackNextSeasonNumber);
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !project) return;
    setError(null);
    if (initialBlueprintNumber === null) {
      setSelectedBlueprintNum(null);
      setSeasonNumber(fallbackNextSeasonNumber);
      setTitle('');
      window.setTimeout(() => {
        titleInputRef.current?.focus();
      }, 0);
    } else if (typeof initialBlueprintNumber === 'number') {
      const matched = uncreatedBlueprints.find(
        (bp) => bp.seasonNumber === initialBlueprintNumber
      );
      if (matched) {
        setSelectedBlueprintNum(matched.seasonNumber);
        setSeasonNumber(matched.seasonNumber);
        setTitle(matched.suggestedTitle);
      } else {
        setSelectedBlueprintNum(null);
        setSeasonNumber(initialBlueprintNumber);
        setTitle('');
        window.setTimeout(() => {
          titleInputRef.current?.focus();
        }, 0);
      }
    } else {
      const firstBp = uncreatedBlueprints[0];
      if (firstBp) {
        setSelectedBlueprintNum(firstBp.seasonNumber);
        setSeasonNumber(firstBp.seasonNumber);
        setTitle(firstBp.suggestedTitle);
      } else {
        setSelectedBlueprintNum(null);
        setSeasonNumber(fallbackNextSeasonNumber);
        setTitle(`第 ${pad2(fallbackNextSeasonNumber)} 季`);
      }
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [
    open,
    project,
    initialBlueprintNumber,
    uncreatedBlueprints,
    fallbackNextSeasonNumber,
    onClose,
  ]);

  if (!open || !project) return null;

  const handleSelectBlueprint = (bp: SeasonBlueprint) => {
    setSelectedBlueprintNum(bp.seasonNumber);
    setSeasonNumber(bp.seasonNumber);
    setTitle(bp.suggestedTitle);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('请输入新一季名称');
      return;
    }

    const prevSeasonIds = new Set(project.seasons.map((s) => s.seasonId));
    setSubmitting(true);
    setError(null);
    try {
      const updated = await api.createSeason(project.projectId, {
        title: trimmedTitle,
        seasonNumber: seasonNumber > 0 ? seasonNumber : undefined,
      });
      const createdSeason =
        updated.seasons.find((s) => !prevSeasonIds.has(s.seasonId)) ??
        updated.seasons.find((s) => s.seasonNumber === seasonNumber) ??
        updated.seasons[updated.seasons.length - 1];

      onCreated(
        updated,
        createdSeason?.seasonId ?? '',
        createdSeason?.episodes[0]?.episodeId
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '开启新一季失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[105] flex items-center justify-center bg-black/78 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="开启新一季"
    >
      <div
        className="animate-cinema-in flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#13151C] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#E2B354]/15 text-[#E2B354]">
              <Layers className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-semibold tracking-[0.03em] text-white">
                开启新一季
              </h2>
              <p className="text-[13px] text-zinc-300">
                {project.name} · 当前已创建 {project.seasons.length} 季
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-white/10 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="min-h-0 flex-1 overflow-y-auto p-6 scrollbar-thin">
          <div className="space-y-5">
            {/* Blueprint Cards */}
            {uncreatedBlueprints.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#E2B354]">
                    <Sparkles className="h-4 w-4" />
                    <span>来自《世界观与四季蓝图》的规划季（点击一键预填）</span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-zinc-400">
                    待开启 {uncreatedBlueprints.length} 季
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3">
                  {uncreatedBlueprints.map((bp) => {
                    const selected = selectedBlueprintNum === bp.seasonNumber;
                    return (
                      <button
                        key={bp.seasonNumber}
                        type="button"
                        onClick={() => handleSelectBlueprint(bp)}
                        className={cn(
                          'group relative rounded-xl border p-4 text-left transition duration-200',
                          selected
                            ? 'border-[#E2B354]/65 bg-[#E2B354]/[0.09] shadow-[0_0_24px_-8px_rgba(226,179,84,0.3)]'
                            : 'border-white/[0.1] bg-[#0D0E13] hover:border-white/[0.24] hover:bg-white/[0.04]'
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={cn(
                                  'rounded-full px-2.5 py-0.5 font-mono text-xs font-medium tabular-nums',
                                  selected
                                    ? 'bg-[#E2B354]/20 text-[#F2D898]'
                                    : 'bg-white/[0.07] text-zinc-200'
                                )}
                              >
                                第 {pad2(bp.seasonNumber)} 季
                              </span>
                              <span className="font-display text-[15px] font-semibold tracking-[0.02em] text-white">
                                {bp.suggestedTitle}
                              </span>
                            </div>
                            {bp.positioning && (
                              <p className="mt-2 text-[13px] leading-relaxed text-[#E9D8A6]">
                                <span className="font-medium text-zinc-300">定位：</span>
                                {bp.positioning}
                              </p>
                            )}
                          </div>
                          <span
                            className={cn(
                              'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition',
                              selected
                                ? 'border-[#E2B354] bg-[#E2B354] text-[#060608]'
                                : 'border-white/20 text-transparent group-hover:border-white/40'
                            )}
                          >
                            <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                          </span>
                        </div>

                        <div className="mt-2.5 space-y-1.5 text-[13px] leading-relaxed text-zinc-300">
                          {bp.coreConflict && (
                            <p>
                              <span className="font-medium text-zinc-200">核心冲突：</span>
                              {bp.coreConflict}
                            </p>
                          )}
                          {bp.subPlot && (
                            <p>
                              <span className="font-medium text-zinc-200">暗线预览：</span>
                              {bp.subPlot}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Manual Inputs */}
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-4">
              <div className="sm:col-span-1">
                <label className="mb-1.5 block text-[13px] font-medium text-zinc-200">
                  季号
                </label>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={seasonNumber}
                  onChange={(e) => {
                    const nextNum = Math.max(1, Math.min(99, Number(e.target.value) || 1));
                    setSeasonNumber(nextNum);
                    if (selectedBlueprintNum !== nextNum) {
                      setSelectedBlueprintNum(null);
                    }
                  }}
                  className="w-full rounded-lg border border-white/[0.14] bg-[#0D0E13] px-3 py-2.5 font-mono text-sm tabular-nums text-zinc-100 outline-none transition focus:border-[#E2B354]/65"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="mb-1.5 block text-[13px] font-medium text-zinc-200">
                  季名（支持手动自定义） *
                </label>
                <input
                  ref={titleInputRef}
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    const match = uncreatedBlueprints.find(
                      (bp) => bp.suggestedTitle === e.target.value.trim()
                    );
                    if (!match) setSelectedBlueprintNum(null);
                  }}
                  placeholder="例如：破产重组 · 宗门查封篇"
                  className="w-full rounded-lg border border-white/[0.14] bg-[#0D0E13] px-3.5 py-2.5 text-sm text-zinc-100 outline-none transition focus:border-[#E2B354]/65"
                  autoFocus={uncreatedBlueprints.length === 0 || initialBlueprintNumber === null}
                />
              </div>
            </div>

            {/* Inheritance Notice */}
            <div className="rounded-xl border border-[#38BDF8]/25 bg-[#38BDF8]/[0.06] px-4 py-3 text-[13px] leading-relaxed text-[#BAE6FD]">
              新一季将自动创建专属资产与分集目录，并无缝继承全季共享的角色/道具/场景母图、实时状态账本与规则库。
            </div>

            {error && (
              <p className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/12 px-3.5 py-2.5 text-[13px] text-[#FCA5A5]">
                {error}
              </p>
            )}
          </div>

          {/* Actions */}
          <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-white/[0.08] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-white/[0.14] bg-white/[0.04] px-5 py-2 text-[13px] font-medium text-zinc-200 transition hover:bg-white/[0.09]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#E2B354] px-5 py-2 text-[13px] font-semibold text-[#060608] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-55"
            >
              <Sparkles className="h-4 w-4" />
              {submitting ? '正在开启…' : `确认开启第 ${pad2(seasonNumber)} 季`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
