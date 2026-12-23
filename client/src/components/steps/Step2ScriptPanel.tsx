import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Gauge,
  RefreshCw,
} from 'lucide-react';
import type { ScriptValidationReport } from '@manju/shared';
import { api } from '../../api/client';
import { cn } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

export const Step2ScriptPanel: React.FC<StepPanelProps> = ({
  projectId,
  seasonId,
  episode,
  stepSummary,
  fileState,
  onEditContent,
  onSaveFile,
  onReloadFile,
}) => {
  const { pushToast } = useToast();
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [spec, setSpec] = useState<90 | 120>(90);
  const [report, setReport] = useState<ScriptValidationReport | null>(null);
  const [validating, setValidating] = useState(false);
  const [linesExpanded, setLinesExpanded] = useState(false);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;

  const handleValidate = async () => {
    setValidating(true);
    try {
      const res = await api.validateScript(projectId, seasonId, episode.episodeId, {
        content,
        spec,
      });
      setReport(res);
      pushToast({
        tone: res.passed ? 'success' : 'warn',
        title: res.passed ? `剧本校验通过（${res.totalChars} 字）` : '发现需要关注的剧本问题',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '剧本校验失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setValidating(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Sticky real-time word count & timing gauge bar */}
      <div className="sticky top-[56px] z-20 space-y-3 rounded-xl border border-white/[0.1] bg-[#111216]/95 p-3.5 shadow-lg backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-[#E5A93C]" />
            <span className="text-xs font-semibold text-zinc-100">实时字数与卡秒仪表</span>
            <div className="ml-1 inline-flex rounded-md border border-white/10 bg-[#0D0E12] p-0.5">
              {([90, 120] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSpec(s)}
                  className={cn(
                    'rounded px-2 py-0.5 font-mono text-[11px] tabular-nums transition',
                    spec === s
                      ? 'bg-[#E5A93C]/25 text-[#F3C363]'
                      : 'text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  {s}s
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleValidate()}
            disabled={validating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#09090B] transition hover:brightness-110 disabled:opacity-60"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', validating && 'animate-spin')} />
            {validating ? '校验中…' : '校验当前草稿'}
          </button>
        </div>

        {report && (
          <div className="space-y-3 border-t border-white/[0.08] pt-3">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg bg-[#0D0E12] px-3 py-2">
                <div className="text-[10.5px] text-zinc-500">总字数 / 硬上限</div>
                <div
                  className={cn(
                    'mt-0.5 font-mono text-sm font-semibold tabular-nums',
                    report.totalChars > report.charLimit.hardMax
                      ? 'text-[#FCA5A5]'
                      : report.totalChars <= report.charLimit.max
                      ? 'text-[#4ADE80]'
                      : 'text-[#F3C363]'
                  )}
                >
                  {report.totalChars} / {report.charLimit.hardMax}
                </div>
              </div>
              <div className="rounded-lg bg-[#0D0E12] px-3 py-2">
                <div className="text-[10.5px] text-zinc-500">总时长弹性区间</div>
                <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                  {report.totalDurationSec.toFixed(1)}s
                  <span className="ml-1 text-[10.5px] font-normal text-zinc-500">
                    ({report.durationRange.min}–{report.durationRange.max}s)
                  </span>
                </div>
              </div>
              <div className="rounded-lg bg-[#0D0E12] px-3 py-2">
                <div className="text-[10.5px] text-zinc-500">留白比例</div>
                <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                  {(report.silenceRatio * 100).toFixed(1)}%
                </div>
              </div>
              <div className="rounded-lg bg-[#0D0E12] px-3 py-2">
                <div className="text-[10.5px] text-zinc-500">终审状态</div>
                <div className="mt-0.5 flex items-center gap-1 text-xs font-semibold">
                  {report.passed ? (
                    <span className="inline-flex items-center gap-1 text-[#4ADE80]">
                      <CheckCircle2 className="h-3.5 w-3.5" /> PASS
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[#FCA5A5]">
                      <AlertTriangle className="h-3.5 w-3.5" /> {report.issues.length} 项提示
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 4-beat progress bars */}
            {report.beats.length > 0 && (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {report.beats.map((b) => {
                  const pct =
                    b.limit && b.limit > 0
                      ? Math.min(100, Math.round((b.chars / b.limit) * 100))
                      : 0;
                  return (
                    <div key={b.beat} className="rounded-lg border border-white/[0.06] bg-[#0D0E12] p-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-zinc-300">
                          第 {b.beat} 拍
                        </span>
                        <span
                          className={cn(
                            'font-mono tabular-nums',
                            b.passed ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
                          )}
                        >
                          {b.chars}
                          {b.limit ? `/${b.limit}` : '字'}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all',
                            b.passed ? 'bg-[#22C55E]' : 'bg-[#EF4444]'
                          )}
                          style={{ width: b.limit ? `${pct}%` : '45%' }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Issues */}
            {report.issues.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/[0.08] p-3">
                {report.issues.map((issue, idx) => (
                  <div
                    key={idx}
                    className={cn(
                      'flex items-start gap-2 text-xs',
                      issue.severity === 'error' ? 'text-[#FCA5A5]' : 'text-[#F5D08A]'
                    )}
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <span className="font-mono text-[10.5px] opacity-80">[{issue.rule}]</span>{' '}
                      {issue.message}
                      {issue.lineNo !== undefined && (
                        <span className="ml-1.5 font-mono text-[10.5px] opacity-70">
                          L{issue.lineNo}
                        </span>
                      )}
                      {issue.snippet && (
                        <code className="ml-1.5 rounded bg-black/30 px-1 font-mono text-[11px]">
                          {issue.snippet}
                        </code>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Expandable extracted lines table */}
            {report.extractedLines.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setLinesExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-300 transition hover:text-zinc-100"
                >
                  {linesExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  逐句台词核对表（{report.extractedLines.length} 句）
                </button>
                {linesExpanded && (
                  <div className="mt-2 max-h-60 overflow-auto rounded-lg border border-white/[0.08] bg-[#0D0E12]">
                    <table className="w-full text-left text-[11.5px]">
                      <thead className="sticky top-0 bg-[#181920] text-zinc-400">
                        <tr>
                          <th className="px-2.5 py-1.5 font-medium">拍</th>
                          <th className="px-2.5 py-1.5 font-medium">行</th>
                          <th className="px-2.5 py-1.5 font-medium">角色</th>
                          <th className="px-2.5 py-1.5 font-medium">台词</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">字数</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.extractedLines.map((line, i) => (
                          <tr
                            key={i}
                            className="border-t border-white/[0.05] text-zinc-300"
                          >
                            <td className="px-2.5 py-1.5 font-mono tabular-nums text-zinc-500">
                              {line.beat}
                            </td>
                            <td className="px-2.5 py-1.5 font-mono tabular-nums text-zinc-500">
                              {line.lineNo}
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 font-medium text-[#F3C363]">
                              {line.speaker}
                            </td>
                            <td className="px-2.5 py-1.5">{line.text}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-zinc-400">
                              {line.chars}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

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
      />

      {fileState?.loading ? (
        <div className="py-10 text-center text-xs text-zinc-500">正在加载单集剧本…</div>
      ) : mode === 'visual' ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#0D0E12] p-5">
          <MarkdownViewer content={content} />
        </div>
      ) : (
        <MarkdownSourceEditor
          value={content}
          readOnly={fileState?.readOnly}
          onChange={(v) => relPath && onEditContent(relPath, v)}
          onSaveShortcut={() => relPath && void onSaveFile(relPath)}
          minHeightClass="min-h-[420px]"
        />
      )}
    </div>
  );
};
