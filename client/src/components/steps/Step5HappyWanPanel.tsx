import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Film,
  MicOff,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type { HappyWanValidationReport } from '@manju/shared';
import { api } from '../../api/client';
import { cn, formatBytes } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

export const Step5HappyWanPanel: React.FC<StepPanelProps> = ({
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
  const [report, setReport] = useState<HappyWanValidationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [openGateId, setOpenGateId] = useState<number | null>(null);
  const [openTaskNo, setOpenTaskNo] = useState<string | null>(null);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;

  const runValidate = async (showToast = false) => {
    setLoading(true);
    try {
      const res = await api.validateHappyWan(projectId, seasonId, episode.episodeId, {
        content: content || undefined,
      });
      setReport(res);
      if (showToast) {
        pushToast({
          tone: res.passed ? 'success' : 'warn',
          title: res.passed
            ? 'HappyWan 8 项自动校验全部通过'
            : 'HappyWan 校验存在待处理项',
        });
      }
    } catch (err) {
      if (showToast) {
        pushToast({
          tone: 'error',
          title: 'HappyWan 校验失败',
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
            className="inline-flex items-center gap-1 rounded-md border border-[#E5A93C]/40 bg-[#E5A93C]/15 px-2.5 py-1 text-[11.5px] font-medium text-[#F3C363] transition hover:bg-[#E5A93C]/25 disabled:opacity-60"
          >
            <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
            运行 8 项校验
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
          {/* 8-Gate Matrix */}
          {report && (
            <>
              <div className="rounded-xl border border-white/[0.08] bg-[#0D0E12] p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-zinc-100">
                    8 项自动校验门禁矩阵
                  </h4>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="rounded border border-[#22C55E]/30 bg-[#22C55E]/10 px-2 py-0.5 text-[#4ADE80]">
                      1080P: {report.resolutionSummary.res1080Sec}s
                    </span>
                    <span className="rounded border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-2 py-0.5 text-[#7DD3FC]">
                      720P: {report.resolutionSummary.res720Sec}s
                    </span>
                    <span className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-300">
                      SKIP: {report.resolutionSummary.skipSec}s
                    </span>
                    <span className="text-zinc-500">
                      合计 {report.resolutionSummary.totalSec}s
                    </span>
                  </div>
                </div>

                {report.resolutionSummary.hasSummaryMismatch && (
                  <div className="mb-3 flex items-start gap-2 rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-3 py-2 text-xs text-[#F5D08A]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      文档声明的秒数（1080P: {report.resolutionSummary.declared1080Sec ?? '—'}s / 720P:{' '}
                      {report.resolutionSummary.declared720Sec ?? '—'}s）与任务实算汇总存在差异，请核对。
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {report.gates.map((gate) => {
                    const active = openGateId === gate.id;
                    const Icon =
                      gate.status === 'pass'
                        ? CheckCircle2
                        : gate.status === 'warn'
                        ? AlertTriangle
                        : XCircle;
                    return (
                      <button
                        key={gate.id}
                        type="button"
                        onClick={() => setOpenGateId(active ? null : gate.id)}
                        className={cn(
                          'rounded-lg border p-2.5 text-left transition',
                          gate.status === 'pass' &&
                            'border-[#22C55E]/25 bg-[#22C55E]/[0.06] hover:border-[#22C55E]/45',
                          gate.status === 'warn' &&
                            'border-[#E5A93C]/35 bg-[#E5A93C]/[0.08] hover:border-[#E5A93C]/55',
                          gate.status === 'fail' &&
                            'border-[#EF4444]/40 bg-[#EF4444]/[0.1] hover:border-[#EF4444]/60'
                        )}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-mono text-[10.5px] text-zinc-400">
                            G{gate.id}
                          </span>
                          <Icon
                            className={cn(
                              'h-3.5 w-3.5',
                              gate.status === 'pass' && 'text-[#22C55E]',
                              gate.status === 'warn' && 'text-[#E5A93C]',
                              gate.status === 'fail' && 'text-[#EF4444]'
                            )}
                          />
                        </div>
                        <div className="mt-1 truncate text-xs font-medium text-zinc-100">
                          {gate.name}
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-zinc-400">
                          {gate.summary}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {openGateId !== null && (() => {
                  const g = report.gates.find((x) => x.id === openGateId);
                  if (!g || g.details.length === 0) return null;
                  return (
                    <div className="mt-3 rounded-lg border border-white/[0.08] bg-[#181920] p-3 text-xs text-zinc-300">
                      <div className="font-medium text-zinc-100">
                        G{g.id} · {g.name} 详情
                      </div>
                      <ul className="mt-1.5 list-disc space-y-1 pl-4 font-mono text-[11px] text-zinc-400">
                        {g.details.map((d, i) => (
                          <li key={i}>{d}</li>
                        ))}
                      </ul>
                    </div>
                  );
                })()}
              </div>

              {/* Asset Readiness Bar */}
              {(report.assetReadiness.missingVoices.length > 0 ||
                report.assetReadiness.missingImages.length > 0) && (
                <div className="space-y-2 rounded-xl border border-[#E5A93C]/35 bg-[#E5A93C]/[0.08] p-4 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-[#F3C363]">
                    <MicOff className="h-4 w-4" />
                    素材齐备度提醒：存在缺失引用素材
                  </div>
                  {report.assetReadiness.missingVoices.length > 0 && (
                    <div className="space-y-1 text-zinc-300">
                      <div className="text-[11px] text-[#F5D08A]">缺失音色母带：</div>
                      {report.assetReadiness.missingVoices.map((mv) => (
                        <div key={mv.fileName} className="font-mono text-[11px]">
                          • {mv.fileName}（受影响任务：{mv.affectedTasks.join('、')}）
                        </div>
                      ))}
                    </div>
                  )}
                  {report.assetReadiness.missingImages.length > 0 && (
                    <div className="space-y-1 text-zinc-300">
                      <div className="text-[11px] text-[#F5D08A]">缺失参考图片：</div>
                      {report.assetReadiness.missingImages.map((mi) => (
                        <div key={mi.fileName} className="font-mono text-[11px]">
                          • {mi.fileName}（受影响任务：{mi.affectedTasks.join('、')}）
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Collapsible Task Cards */}
              {report.tasks.length > 0 && (
                <div className="space-y-2">
                  {report.tasks.map((task) => {
                    const expanded = openTaskNo === task.taskNo;
                    return (
                      <div
                        key={task.taskNo}
                        className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#0D0E12]"
                      >
                        <button
                          type="button"
                          onClick={() => setOpenTaskNo(expanded ? null : task.taskNo)}
                          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-white/[0.02]"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                            )}
                            <span className="font-mono text-xs font-semibold text-[#E5A93C]">
                              {task.taskNo}
                            </span>
                            <span className="truncate text-xs text-zinc-300">
                              {task.shots}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] tabular-nums">
                            <span className="text-zinc-400">{task.durationSec}s</span>
                            <span
                              className={cn(
                                'rounded border px-1.5 py-0.5',
                                task.isSkip
                                  ? 'border-white/10 bg-white/[0.04] text-zinc-500'
                                  : task.resolution.includes('1080')
                                  ? 'border-[#22C55E]/30 bg-[#22C55E]/10 text-[#4ADE80]'
                                  : 'border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#7DD3FC]'
                              )}
                            >
                              {task.isSkip ? 'SKIP' : task.resolution}
                            </span>
                            {task.videoUrl && (
                              <span className="inline-flex items-center gap-1 rounded border border-[#22C55E]/30 bg-[#22C55E]/10 px-1.5 py-0.5 text-[#4ADE80]">
                                <Film className="h-2.5 w-2.5" /> 底片
                              </span>
                            )}
                          </div>
                        </button>

                        {expanded && (
                          <div className="space-y-3 border-t border-white/[0.06] p-4">
                            <div className="flex flex-wrap gap-2">
                              {task.assets.map((asset, i) => (
                                <span
                                  key={`${asset.slot}-${i}`}
                                  className={cn(
                                    'rounded border px-2 py-0.5 font-mono text-[10.5px]',
                                    asset.existsOnDisk
                                      ? 'border-white/12 bg-white/[0.04] text-zinc-300'
                                      : 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
                                  )}
                                >
                                  [{asset.slot}] {asset.fileName}
                                </span>
                              ))}
                            </div>
                            {task.videoUrl && (
                              <div className="space-y-2">
                                <video
                                  src={task.videoUrl}
                                  controls
                                  className="max-h-72 w-full rounded-lg border border-white/10 bg-black"
                                />
                                {task.videoMeta && (
                                  <pre className="overflow-x-auto rounded-lg border border-white/[0.06] bg-[#181920] p-2.5 font-mono text-[10.5px] text-zinc-400">
                                    {JSON.stringify(task.videoMeta, null, 2)}
                                  </pre>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Video Clips Monitor */}
          {episode.videoClips.length > 0 && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0E12] p-4">
              <h4 className="mb-3 flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Film className="h-4 w-4 text-[#22C55E]" />
                视频底片监视器（{episode.videoClips.length} 条）
              </h4>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {episode.videoClips.map((clip) => (
                  <button
                    key={clip.id}
                    type="button"
                    onClick={() =>
                      onOpenLightbox({
                        kind: 'video',
                        url: clip.url,
                        title: clip.name,
                        relPath: clip.relPath,
                      })
                    }
                    className="group overflow-hidden rounded-lg border border-white/[0.08] bg-[#181920] text-left transition hover:border-[#E5A93C]/50"
                  >
                    <div className="relative aspect-video bg-black">
                      <video
                        src={clip.url}
                        muted
                        playsInline
                        preload="metadata"
                        className="h-full w-full object-cover opacity-85 group-hover:opacity-100"
                      />
                      <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                        <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/30 bg-black/60 text-[#E5A93C]">
                          <Play className="ml-0.5 h-4 w-4 fill-current" />
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between px-3 py-2">
                      <span className="truncate font-mono text-[11px] text-zinc-200">
                        {clip.name}
                      </span>
                      <span className="ml-2 shrink-0 font-mono text-[10px] tabular-nums text-zinc-500">
                        {formatBytes(clip.size)}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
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
