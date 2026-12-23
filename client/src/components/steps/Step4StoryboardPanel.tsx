import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Image as ImageIcon, RefreshCw } from 'lucide-react';
import type { StoryboardValidationReport } from '@manju/shared';
import { api } from '../../api/client';
import { cn } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

export const Step4StoryboardPanel: React.FC<StepPanelProps> = ({
  projectId,
  seasonId,
  episode,
  stepSummary,
  fileState,
  onEditContent,
  onSaveFile,
  onReloadFile,
  onOpenLightbox,
  validationVersion = 0,
}) => {
  const { pushToast } = useToast();
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [report, setReport] = useState<StoryboardValidationReport | null>(null);
  const [loading, setLoading] = useState(false);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;

  const runValidate = async (showToast = false) => {
    setLoading(true);
    try {
      const res = await api.validateStoryboard(projectId, seasonId, episode.episodeId, {
        content: content || undefined,
      });
      setReport(res);
      if (showToast) {
        pushToast({
          tone: res.passed ? 'success' : 'warn',
          title: `已解析 ${res.shotCount} 个分镜`,
        });
      }
    } catch (err) {
      if (showToast) {
        pushToast({
          tone: 'error',
          title: '分镜解析失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (stepSummary.fileExists && (!report || validationVersion > 0)) {
      void runValidate(false);
    }
  }, [stepSummary.fileExists, validationVersion]);

  const tierClass = (tier: string) => {
    const t = tier.toUpperCase();
    if (t.includes('S')) return 'border-[#E5A93C]/45 bg-[#E5A93C]/15 text-[#F3C363]';
    if (t.includes('A')) return 'border-[#38BDF8]/40 bg-[#38BDF8]/12 text-[#7DD3FC]';
    return 'border-white/12 bg-white/[0.05] text-zinc-300';
  };

  return (
    <div className="space-y-4">
      <FileEditorHeader
        relPath={relPath}
        readOnly={fileState?.readOnly}
        dirty={dirty}
        saving={fileState?.saving}
        conflictMessage={fileState?.conflictMessage}
        mode={mode}
        onModeChange={setMode}
        onSave={relPath ? () => void onSaveFile(relPath) : undefined}
        onReload={relPath ? () => void onReloadFile(relPath) : undefined}
        extraRight={
          <button
            type="button"
            onClick={() => void runValidate(true)}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-md border border-[#38BDF8]/35 bg-[#38BDF8]/12 px-2.5 py-1 text-[11.5px] font-medium text-[#7DD3FC] transition hover:bg-[#38BDF8]/20 disabled:opacity-60"
          >
            <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
            解析校验
          </button>
        }
      />

      {mode === 'source' ? (
        <MarkdownSourceEditor
          value={content}
          readOnly={fileState?.readOnly}
          onChange={(v) => relPath && onEditContent(relPath, v)}
          onSaveShortcut={() => relPath && void onSaveFile(relPath)}
          minHeightClass="min-h-[420px]"
        />
      ) : (
        <div className="space-y-4">
          {report && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0D0E12] px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    {report.passed ? (
                      <CheckCircle2 className="h-4 w-4 text-[#22C55E]" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-[#E5A93C]" />
                    )}
                    <span className="font-mono tabular-nums text-zinc-100">
                      共 {report.shotCount} 镜
                    </span>
                    <span className="text-zinc-500">
                      (建议 {report.recommendedRange.min}–{report.recommendedRange.max} 镜)
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="rounded border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-2 py-0.5 text-[#F3C363]">
                    S: {report.tierSummary.S}
                  </span>
                  <span className="rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2 py-0.5 text-[#7DD3FC]">
                    A: {report.tierSummary.A}
                  </span>
                  <span className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-300">
                    B: {report.tierSummary.B}
                  </span>
                </div>
              </div>

              {report.shots.length > 0 && (
                <div className="space-y-2.5">
                  {report.shots.map((shot, idx) => (
                    <div
                      key={`${shot.shotNo}-${idx}`}
                      className="rounded-xl border border-white/[0.08] bg-[#0D0E12] p-4 transition hover:border-white/15"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono text-xs font-semibold tabular-nums text-[#E5A93C]">
                            {shot.shotNo}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                            {shot.timeRange} · {shot.durationSec}s
                          </span>
                          {shot.framing && (
                            <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10.5px] text-zinc-300">
                              {shot.framing}
                            </span>
                          )}
                        </div>
                        <span
                          className={cn(
                            'rounded border px-2 py-0.5 font-mono text-[10.5px] font-semibold',
                            tierClass(shot.tier)
                          )}
                        >
                          {shot.tier || 'B'}
                        </span>
                      </div>

                      {shot.actionPrompt && (
                        <p className="mt-2.5 text-[12.5px] leading-relaxed text-zinc-200">
                          {shot.actionPrompt}
                        </p>
                      )}

                      {(shot.uiOverlay || shot.audioCue) && (
                        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-zinc-400">
                          {shot.uiOverlay && <span>花字/UI：{shot.uiOverlay}</span>}
                          {shot.audioCue && <span>音效：{shot.audioCue}</span>}
                        </div>
                      )}

                      {/* Clickable asset ref thumbnail capsules */}
                      {shot.resolvedAssets.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {shot.resolvedAssets.map((asset) => (
                            <button
                              key={asset.ref}
                              type="button"
                              onClick={() => {
                                if (!asset.url) return;
                                onOpenLightbox({
                                  kind: 'image',
                                  url: asset.url,
                                  title: asset.name ?? asset.ref,
                                  subtitle: `分镜 ${shot.shotNo} 引用资产`,
                                });
                              }}
                              disabled={!asset.url}
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-full border py-0.5 pl-1 pr-2.5 text-[11px] transition',
                                asset.existsOnDisk && asset.url
                                  ? 'border-white/12 bg-white/[0.04] text-zinc-200 hover:border-[#E5A93C]/50'
                                  : 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#FCA5A5]'
                              )}
                            >
                              {asset.url ? (
                                <img
                                  src={asset.url}
                                  alt={asset.name ?? asset.ref}
                                  className="h-5 w-5 rounded-full object-cover"
                                />
                              ) : (
                                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/10">
                                  <ImageIcon className="h-3 w-3" />
                                </span>
                              )}
                              <span className="font-mono text-[10.5px]">{asset.ref}</span>
                              {asset.name && (
                                <span className="max-w-[100px] truncate text-zinc-400">
                                  {asset.name}
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {report.issues.length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-[#E5A93C]/30 bg-[#E5A93C]/[0.07] p-3.5 text-xs text-[#F5D08A]">
                  {report.issues.map((issue, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        <strong className="font-mono text-[10.5px]">[{issue.rule}]</strong>{' '}
                        {issue.message}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {!report && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0E12] p-5">
              <MarkdownViewer content={content} />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
