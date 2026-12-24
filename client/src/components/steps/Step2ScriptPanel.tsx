import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import type { RhythmMode, ScriptValidationReport } from '@manju/shared';
import { api } from '../../api/client';
import { cn } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { RhythmModeBar } from '../RhythmModeBar';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

interface ScreenplayBlock {
  kind: 'heading' | 'cue' | 'divider' | 'note';
  timecode?: string;
  label?: string;
  speaker?: string;
  text: string;
}

/**
 * Lightweight two-column screenplay parser for cinema reading view.
 * Falls back cleanly to standard MarkdownViewer if script has no recognizable timecodes/dialogue.
 */
function parseScreenplay(raw: string): { blocks: ScreenplayBlock[]; isScreenplay: boolean } {
  const lines = raw.split(/\r?\n/);
  const blocks: ScreenplayBlock[] = [];
  let cueCount = 0;

  const tcRegex = /^\s*[-*]?\s*(?:\*\*)?(?:\[)?(\d{1,2}:\d{2}(?:\.\d+)?(?:\s*[-–~]\s*\d{1,2}:\d{2}(?:\.\d+)?)?|\d{1,3}(?:\.\d+)?s\s*[-–~]\s*\d{1,3}(?:\.\d+)?s)(?:\])?(?:\*\*)?\s*[:：|｜]?\s*(.*)$/i;
  const dlgRegex = /^\s*(?:\*\*)?([\u4e00-\u9fa5A-Za-z0-9·]{1,12})(?:\*\*)?\s*(?:（([^）]+)）|\(([^)]+)\))?\s*[:：]\s*(.+)$/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^---+$/.test(line)) {
      blocks.push({ kind: 'divider', text: '' });
      continue;
    }

    if (/^#{1,4}\s+/.test(line)) {
      blocks.push({
        kind: 'heading',
        text: line.replace(/^#{1,4}\s+/, '').replace(/\*\*/g, ''),
      });
      continue;
    }

    const tcMatch = line.match(tcRegex);
    if (tcMatch) {
      cueCount += 1;
      const rest = (tcMatch[2] ?? '').trim();
      const dlgInRest = rest.match(dlgRegex);
      if (dlgInRest) {
        blocks.push({
          kind: 'cue',
          timecode: tcMatch[1].trim(),
          speaker: dlgInRest[1].trim(),
          label: (dlgInRest[2] ?? dlgInRest[3] ?? '').trim() || undefined,
          text: dlgInRest[4].trim(),
        });
      } else {
        blocks.push({
          kind: 'cue',
          timecode: tcMatch[1].trim(),
          text: rest.replace(/\*\*/g, ''),
        });
      }
      continue;
    }

    const dlgMatch = line.match(dlgRegex);
    if (dlgMatch) {
      const speaker = dlgMatch[1].trim();
      const isTag = /^(音效|BGM|配乐|花字|字幕|镜头|景别|画面|动作|特效|时长|字数|备注|转场)$/i.test(
        speaker
      );
      if (isTag) {
        blocks.push({
          kind: 'cue',
          timecode: speaker,
          text: dlgMatch[4].trim(),
        });
      } else {
        cueCount += 1;
        blocks.push({
          kind: 'cue',
          speaker,
          label: (dlgMatch[2] ?? dlgMatch[3] ?? '').trim() || undefined,
          text: dlgMatch[4].trim(),
        });
      }
      continue;
    }

    blocks.push({
      kind: 'note',
      text: line.replace(/^[-*]\s+/, '').replace(/\*\*/g, ''),
    });
  }

  return { blocks, isScreenplay: cueCount >= 2 };
}

export const Step2ScriptPanel: React.FC<StepPanelProps> = ({
  projectId,
  seasonId,
  episode,
  stepSummary,
  fileState,
  onEditContent,
  onSaveFile,
  onReloadFile,
  onUpdateSettings,
  settingsSaving = false,
  validationVersion = 0,
}) => {
  const { pushToast } = useToast();
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [report, setReport] = useState<ScriptValidationReport | null>(null);
  const [validatedContent, setValidatedContent] = useState<string | null>(null);
  const [validating, setValidating] = useState(false);
  const [linesExpanded, setLinesExpanded] = useState(false);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;
  const reportStale =
    report !== null && validatedContent !== null && content !== validatedContent;

  const runValidate = async (
    override?: { rhythmMode?: RhythmMode; spec?: 90 | 120 },
    showToast = false
  ) => {
    setValidating(true);
    const submittedContent = fileState !== undefined ? fileState.content : undefined;
    try {
      const res = await api.validateScript(projectId, seasonId, episode.episodeId, {
        content: submittedContent,
        spec: override?.spec ?? episode.scriptSpec,
        rhythmMode: override?.rhythmMode ?? episode.rhythmMode,
      });
      setReport(res);
      setValidatedContent(submittedContent ?? content);
      if (showToast) {
        pushToast({
          tone: res.passed ? 'success' : 'warn',
          title: res.passed
            ? `剧本校验通过（${res.totalChars} 字）`
            : `发现 ${res.issues.length} 项待关注问题`,
        });
      }
    } catch (err) {
      if (showToast) {
        pushToast({
          tone: 'error',
          title: '剧本校验失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
      }
    } finally {
      setValidating(false);
    }
  };

  useEffect(() => {
    if (fileState !== undefined && !fileState.loading && (content || validationVersion > 0)) {
      void runValidate(undefined, false);
    }
  }, [episode.rhythmMode, episode.scriptSpec, validationVersion, fileState?.loading, Boolean(content)]);

  const handleChangeMode = async (nextMode: RhythmMode) => {
    if (onUpdateSettings) {
      const ok = await onUpdateSettings({ rhythmMode: nextMode });
      if (!ok) return;
    }
    void runValidate({ rhythmMode: nextMode }, false);
  };

  const handleChangeSpec = async (nextSpec: 90 | 120) => {
    if (onUpdateSettings) {
      const ok = await onUpdateSettings({ scriptSpec: nextSpec });
      if (!ok) return;
    }
    void runValidate({ spec: nextSpec }, false);
  };

  const screenplay = useMemo(() => parseScreenplay(content), [content]);

  return (
    <div className="space-y-6">
      {/* Rhythm & Spec controls */}
      <RhythmModeBar
        rhythmMode={episode.rhythmMode}
        scriptSpec={episode.scriptSpec}
        saving={settingsSaving}
        onChangeMode={(m) => void handleChangeMode(m)}
        onChangeSpec={(s) => void handleChangeSpec(s)}
      />

      {/* Ultra-thin single-row telemetry bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] pb-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-[11.5px] tabular-nums">
          <div>
            <span className="text-zinc-500">实测字数 </span>
            <span
              className={cn(
                'font-medium',
                !report
                  ? 'text-zinc-300'
                  : report.totalChars > report.charLimit.hardMax
                  ? 'text-[#FCA5A5]'
                  : report.totalChars <= report.charLimit.max
                  ? 'text-[#34D399]'
                  : 'text-[#E2B354]'
              )}
            >
              {report ? `${report.totalChars} / ${report.charLimit.hardMax}` : '—'}
            </span>
          </div>

          <div>
            <span className="text-zinc-500">卡秒时长 </span>
            <span className="font-medium text-zinc-100">
              {report ? `${report.totalDurationSec.toFixed(1)}s` : '—'}
            </span>
          </div>

          <div>
            <span className="text-zinc-500">无对白窗口 </span>
            <span className="font-medium text-zinc-100">
              {report ? `${(report.silenceRatio * 100).toFixed(1)}%` : '—'}
            </span>
          </div>

          <div>
            <span className="text-zinc-500">动作密度 </span>
            <span
              className={cn(
                'font-medium',
                report?.actionDensity?.passed === false ? 'text-[#E2B354]' : 'text-zinc-100'
              )}
            >
              {report?.actionDensity
                ? `${report.actionDensity.actionCount} 处`
                : '—'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {report ? (
              reportStale ? (
                <span className="inline-flex items-center gap-1 text-[#E2B354]">
                  <AlertTriangle className="h-3.5 w-3.5" /> 草稿已修改（结果已过期）
                </span>
              ) : report.passed ? (
                <span className="inline-flex items-center gap-1 text-[#34D399]">
                  <CheckCircle2 className="h-3.5 w-3.5" /> PASS
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[#FCA5A5]">
                  <AlertTriangle className="h-3.5 w-3.5" /> {report.issues.length} 项提示
                </span>
              )
            ) : (
              <span className="text-zinc-500">待校验</span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void runValidate(undefined, true)}
          disabled={validating}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/35 bg-[#E2B354]/[0.1] px-3.5 py-1.5 text-xs font-medium text-[#EDD08A] transition hover:bg-[#E2B354]/[0.18] disabled:opacity-50"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', validating && 'animate-spin')} />
          {validating ? '校验中…' : '校验草稿'}
        </button>
      </div>

      {/* Restrained ruleNotes notice strip */}
      {report?.ruleNotes && report.ruleNotes.length > 0 && (
        <div className="space-y-1 border-l-2 border-[#E2B354]/50 pl-3.5 text-xs leading-relaxed text-[#EDD08A]/85">
          {report.ruleNotes.map((note, idx) => (
            <div key={idx}>{note}</div>
          ))}
        </div>
      )}

      {/* Compact beat progress bars when present */}
      {report && report.beats.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {report.beats.map((b) => {
            const pct =
              b.limit && b.limit > 0
                ? Math.min(100, Math.round((b.chars / b.limit) * 100))
                : 45;
            return (
              <div key={b.beat} className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">第 {b.beat} 拍</span>
                  <span
                    className={cn(
                      'font-mono tabular-nums',
                      b.passed ? 'text-[#34D399]' : 'text-[#FCA5A5]'
                    )}
                  >
                    {b.chars}
                    {b.limit ? `/${b.limit}` : '字'}
                  </span>
                </div>
                <div className="h-[2px] overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      b.passed ? 'bg-[#34D399]' : 'bg-[#EF4444]'
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Issues strip */}
      {report && report.issues.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-[#EF4444]/20 bg-[#EF4444]/[0.05] px-4 py-3">
          {report.issues.map((issue, idx) => (
            <div
              key={idx}
              className={cn(
                'flex items-start gap-2 text-xs',
                issue.severity === 'error' ? 'text-[#FCA5A5]' : 'text-[#EDD08A]'
              )}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <span className="font-mono text-[10.5px] opacity-75">[{issue.rule}]</span>{' '}
                {issue.message}
                {issue.lineNo !== undefined && (
                  <span className="ml-1.5 font-mono text-[10.5px] opacity-60">
                    L{issue.lineNo}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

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
        <div className="py-14 text-center font-mono text-xs text-zinc-500">
          正在加载单集剧本…
        </div>
      ) : mode === 'source' ? (
        <MarkdownSourceEditor
          value={content}
          readOnly={fileState?.readOnly}
          onChange={(v) => relPath && onEditContent(relPath, v)}
          onSaveShortcut={() => relPath && void onSaveFile(relPath)}
          minHeightClass="min-h-[460px]"
        />
      ) : screenplay.isScreenplay ? (
        /* Two-column cinema screenplay reading layout */
        <article className="rounded-2xl border border-white/[0.07] bg-[#0D0E13]/85 px-6 py-7 sm:px-9 sm:py-8">
          <div className="space-y-4">
            {screenplay.blocks.map((block, idx) => {
              if (block.kind === 'divider') {
                return <hr key={idx} className="my-6 border-white/[0.06]" />;
              }
              if (block.kind === 'heading') {
                return (
                  <h3
                    key={idx}
                    className="pt-4 font-display text-lg font-semibold tracking-[0.04em] text-[#E2B354] first:pt-0"
                  >
                    {block.text}
                  </h3>
                );
              }
              if (block.kind === 'note') {
                return (
                  <div
                    key={idx}
                    className="grid grid-cols-1 gap-2 sm:grid-cols-[112px_1fr] sm:gap-6"
                  >
                    <div className="hidden sm:block" />
                    <p className="text-[13px] leading-[1.8] text-zinc-400">{block.text}</p>
                  </div>
                );
              }
              return (
                <div
                  key={idx}
                  className="grid grid-cols-1 gap-1.5 sm:grid-cols-[112px_1fr] sm:gap-6"
                >
                  {/* Left monospace timecode / cue tag column */}
                  <div className="pt-0.5 font-mono text-[11px] tabular-nums tracking-[0.06em] text-zinc-500 sm:text-right">
                    {block.timecode ?? (block.speaker ? '台词' : '')}
                  </div>
                  {/* Right 3D action / SFX / high-contrast dialogue column */}
                  <div className="min-w-0">
                    {block.speaker ? (
                      <div className="space-y-0.5">
                        <div className="flex items-baseline gap-2">
                          <span className="font-display text-[13.5px] font-semibold tracking-[0.04em] text-zinc-100">
                            {block.speaker}
                          </span>
                          {block.label && (
                            <span className="text-[11px] text-zinc-500">（{block.label}）</span>
                          )}
                        </div>
                        <p className="text-[14px] leading-[1.85] text-zinc-50">{block.text}</p>
                      </div>
                    ) : (
                      <p className="text-[13px] leading-[1.8] text-zinc-300">{block.text}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </article>
      ) : (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0D0E13]/85 p-6 sm:p-8">
          <MarkdownViewer content={content} />
        </div>
      )}

      {/* Expandable extracted dialogue lines */}
      {report && report.extractedLines.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setLinesExpanded((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 transition hover:text-zinc-100"
          >
            {linesExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>逐句台词核对表（{report.extractedLines.length} 句）</span>
          </button>
          {linesExpanded && (
            <div className="mt-3 max-h-64 overflow-auto rounded-xl border border-white/[0.07] bg-[#0D0E13]">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#13151C] font-mono text-[10.5px] text-zinc-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">拍</th>
                    <th className="px-3 py-2 font-medium">行</th>
                    <th className="px-3 py-2 font-medium">角色</th>
                    <th className="px-3 py-2 font-medium">台词</th>
                    <th className="px-3 py-2 text-right font-medium">字数</th>
                  </tr>
                </thead>
                <tbody>
                  {report.extractedLines.map((line, i) => (
                    <tr key={i} className="border-t border-white/[0.05] text-zinc-300">
                      <td className="px-3 py-2 font-mono tabular-nums text-zinc-500">
                        {line.beat}
                      </td>
                      <td className="px-3 py-2 font-mono tabular-nums text-zinc-500">
                        {line.lineNo}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-[#E2B354]">
                        {line.speaker}
                      </td>
                      <td className="px-3 py-2">{line.text}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-400">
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
  );
};
