import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRightCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Eye,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { SCRIPT_SPEC_LABELS, SCRIPT_SPEC_OPTIONS } from '@manju/shared';
import type {
  EpisodeDetail,
  EpisodeSettingsReq,
  ScriptValidationReport,
  ValidationIssue,
} from '@manju/shared';
import { api } from '../../api/client';
import { cn } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { useToast } from '../Toast';
import type { FileBufferState } from '../steps/types';

interface ScriptQaFusionViewProps {
  projectId: string;
  seasonId: string;
  episode: EpisodeDetail;
  scriptFile?: FileBufferState;
  qaFile?: FileBufferState;
  scriptReport: ScriptValidationReport | null;
  qaVerdict: 'pass' | 'fail' | 'pending';
  validating: boolean;
  settingsSaving: boolean;
  dryRunPreview: boolean;
  onDryRunPreviewChange: (val: boolean) => void;
  onEditContent: (relPath: string, nextContent: string) => void;
  onSaveFile: (relPath: string) => Promise<void>;
  onReloadFile: (relPath: string) => Promise<void>;
  onUpdateSettings: (patch: EpisodeSettingsReq) => Promise<boolean>;
  onValidateScript: (showToast?: boolean) => Promise<void>;
  onTriggerAiRewrite: (instruction?: string) => void;
  onTriggerAiQa: () => void;
  onRefreshEpisode: () => Promise<void>;
  onSyncToCanvas: () => void;
}

interface ParsedBeatLine {
  lineNo: number;
  raw: string;
  speaker?: string;
  text: string;
  kind: 'dialogue' | 'action' | 'heading' | 'note' | 'table';
  tableRows?: string[][];
}

interface ParsedBeatGroup {
  title: string;
  lines: ParsedBeatLine[];
}

function cleanInlineMarkdown(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*]\s+/, '');
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => cleanInlineMarkdown(c.trim()));
}

function isTableSeparator(line: string): boolean {
  return /^\|?[\s:|-]+\|?$/.test(line.trim()) && line.includes('-');
}

function parseScriptIntoBeats(raw: string): ParsedBeatGroup[] {
  if (!raw.trim()) return [];
  const rawLines = raw.split(/\r?\n/);
  const groups: ParsedBeatGroup[] = [];
  let current: ParsedBeatGroup = { title: '剧本正文', lines: [] };

  const dlgRegex =
    /^\s*(?:\*\*)?([\u4e00-\u9fa5A-Za-z0-9·]{1,12})(?:\*\*)?\s*(?:（([^）]+)）|\(([^)]+)\))?\s*[:：]\s*(.+)$/;

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNo = idx + 1;
    const trimmed = rawLines[idx].trim();
    if (!trimmed) continue;

    if (/^#{1,3}\s+/.test(trimmed)) {
      if (current.lines.length > 0) {
        groups.push(current);
      }
      current = {
        title: cleanInlineMarkdown(trimmed.replace(/^#{1,3}\s+/, '')),
        lines: [],
      };
      continue;
    }

    if (/^---+$/.test(trimmed)) continue;

    // Group consecutive Markdown table lines into a single formatted table block
    if (trimmed.startsWith('|') && trimmed.includes('|')) {
      const tableRows: string[][] = [];
      let endIdx = idx;
      while (endIdx < rawLines.length) {
        const t = rawLines[endIdx].trim();
        if (!t.startsWith('|')) break;
        if (!isTableSeparator(t)) {
          tableRows.push(splitTableRow(t));
        }
        endIdx += 1;
      }
      if (tableRows.length > 0) {
        current.lines.push({
          lineNo,
          raw: trimmed,
          text: '',
          kind: 'table',
          tableRows,
        });
      }
      idx = endIdx - 1;
      continue;
    }

    const m = trimmed.match(dlgRegex);
    if (m) {
      const speaker = m[1].trim();
      const isCue = /^(音效|BGM|配乐|花字|字幕|镜头|景别|画面|动作|特效|时长|字数|备注|转场)$/i.test(
        speaker
      );
      current.lines.push({
        lineNo,
        raw: trimmed,
        speaker,
        text: cleanInlineMarkdown(m[4].trim()),
        kind: isCue ? 'action' : 'dialogue',
      });
      continue;
    }

    current.lines.push({
      lineNo,
      raw: trimmed,
      text: cleanInlineMarkdown(trimmed),
      kind: trimmed.startsWith('△') || trimmed.startsWith('(') || trimmed.startsWith('（') ? 'action' : 'note',
    });
  }

  if (current.lines.length > 0) groups.push(current);
  return groups;
}

export const ScriptQaFusionView: React.FC<ScriptQaFusionViewProps> = ({
  projectId,
  seasonId,
  episode,
  scriptFile,
  qaFile,
  scriptReport,
  qaVerdict,
  validating,
  settingsSaving,
  dryRunPreview,
  onDryRunPreviewChange,
  onEditContent,
  onSaveFile,
  onReloadFile,
  onUpdateSettings,
  onValidateScript,
  onTriggerAiRewrite,
  onTriggerAiQa,
  onRefreshEpisode,
  onSyncToCanvas,
}) => {
  const { pushToast } = useToast();
  const [viewMode, setViewMode] = useState<'reading' | 'source'>('reading');
  const [pulseLineNo, setPulseLineNo] = useState<number | null>(null);
  const [qaSourceOpen, setQaSourceOpen] = useState(false);
  const [qaSourceMode, setQaSourceMode] = useState<'visual' | 'source'>('source');
  const [overrideReason, setOverrideReason] = useState('');
  const [overriding, setOverriding] = useState(false);

  const scriptRelPath = scriptFile?.relPath ?? episode.steps.find((s) => s.step === 2)?.primaryFileRelPath ?? '';
  const qaRelPath = qaFile?.relPath ?? episode.steps.find((s) => s.step === 3)?.primaryFileRelPath ?? '';
  const scriptContent = scriptFile?.content ?? '';
  const qaContent = qaFile?.content ?? '';
  const scriptDirty = Boolean(scriptFile && scriptFile.content !== scriptFile.savedContent);
  const qaDirty = Boolean(qaFile && qaFile.content !== qaFile.savedContent);

  const beatGroups = useMemo(() => parseScriptIntoBeats(scriptContent), [scriptContent]);

  const issueByLine = useMemo(() => {
    const map = new Map<number, ValidationIssue[]>();
    for (const issue of scriptReport?.issues ?? []) {
      if (typeof issue.lineNo === 'number') {
        const list = map.get(issue.lineNo) ?? [];
        list.push(issue);
        map.set(issue.lineNo, list);
      }
    }
    return map;
  }, [scriptReport]);

  const locateLine = (lineNo?: number) => {
    if (!lineNo) return;
    setViewMode('reading');
    setPulseLineNo(null);
    requestAnimationFrame(() => {
      const el = document.getElementById(`script-line-${lineNo}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setPulseLineNo(lineNo);
        window.setTimeout(() => setPulseLineNo((cur) => (cur === lineNo ? null : cur)), 2500);
      }
    });
  };

  const redlineCount = useMemo(
    () =>
      (scriptReport?.issues ?? []).filter((i) =>
        /红线|禁词|违规|合规|敏感/i.test(`${i.rule} ${i.message}`)
      ).length,
    [scriptReport]
  );

  const maxRetries = episode.maxQaRetries || 3;
  const tripped = episode.circuitBreakerTripped;

  const handleOverrideCircuit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideReason.trim()) {
      pushToast({ tone: 'warn', title: '请输入解除熔断原因' });
      return;
    }
    setOverriding(true);
    try {
      await api.overrideCircuit(projectId, seasonId, episode.episodeId, {
        reason: overrideReason.trim(),
      });
      setOverrideReason('');
      pushToast({ tone: 'success', title: '已人工解除质检熔断' });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '解除熔断失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setOverriding(false);
    }
  };

  const overHardMax =
    scriptReport !== null && scriptReport.totalChars > scriptReport.charLimit.hardMax;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#07080b]">
      {/* Top Spec & Action Bar */}
      <div className="shrink-0 space-y-3 border-b border-white/[0.08] bg-[#0d0e13] px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/35 bg-purple-500/15 px-2.5 py-1 text-xs font-semibold text-purple-200">
              剧本 × 独立质检融合工作区
            </span>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-zinc-400">全集字数:</span>
              <span
                className={cn(
                  'font-mono font-bold tabular-nums',
                  !scriptReport
                    ? 'text-zinc-300'
                    : overHardMax
                    ? 'text-[#FCA5A5]'
                    : scriptReport.totalChars <= scriptReport.charLimit.max
                    ? 'text-[#6EE7B7]'
                    : 'text-[#edd08a]'
                )}
              >
                {scriptReport
                  ? `${scriptReport.totalChars} / ${scriptReport.charLimit.hardMax} 字`
                  : '待校验'}
              </span>
              {overHardMax && (
                <span className="rounded border border-[#EF4444]/35 bg-[#EF4444]/15 px-1.5 py-0.5 text-xs text-[#FCA5A5]">
                  超硬上限
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Reading / Source Switch */}
            <div className="inline-flex rounded-full border border-white/[0.1] bg-[#090a0f] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('reading')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition active:scale-95',
                  viewMode === 'reading'
                    ? 'bg-[#e2b354]/20 text-[#fff0c2] ring-1 ring-[#e2b354]/40'
                    : 'text-zinc-400 hover:text-white'
                )}
              >
                <Eye className="h-3.5 w-3.5" />
                阅读
              </button>
              <button
                type="button"
                onClick={() => setViewMode('source')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition active:scale-95',
                  viewMode === 'source'
                    ? 'bg-[#e2b354]/20 text-[#fff0c2] ring-1 ring-[#e2b354]/40'
                    : 'text-zinc-400 hover:text-white'
                )}
              >
                <Code2 className="h-3.5 w-3.5" />
                源码
              </button>
            </div>

            {scriptRelPath && (
              <button
                type="button"
                disabled={!scriptDirty || scriptFile?.saving}
                onClick={() => void onSaveFile(scriptRelPath)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition',
                  scriptDirty
                    ? 'bg-[#e2b354] text-[#090a0d] hover:brightness-110'
                    : 'border border-white/[0.1] bg-white/[0.04] text-zinc-400'
                )}
              >
                <Save className="h-3.5 w-3.5" />
                {scriptFile?.saving ? '保存中…' : '保存剧本'}
              </button>
            )}

            <button
              type="button"
              disabled={validating}
              onClick={() => void onValidateScript(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.14] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.1] disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', validating && 'animate-spin')} />
              校验草稿
            </button>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#0b0c10] px-2.5 py-1.5 text-xs text-zinc-200">
              <input
                type="checkbox"
                checked={dryRunPreview}
                onChange={(e) => onDryRunPreviewChange(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[#e2b354]"
              />
              <span>演练模式</span>
            </label>

            {(() => {
              const hasScript = Boolean(scriptContent.trim());
              const step3 = episode.steps.find((s) => s.step === 3);
              const qaDisabled =
                !hasScript ||
                episode.circuitBreakerTripped ||
                step3?.status === 'locked' ||
                (scriptReport !== null && !scriptReport.passed);
              const qaIsPrimary = hasScript && !qaDisabled && qaVerdict !== 'pass';
              return (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onTriggerAiRewrite(
                        qaVerdict === 'fail'
                          ? '请先读取已挂载的上轮独立质检报告，逐项修复其中的全部 FAIL/问题项并覆写目标剧本文件。'
                          : undefined
                      )
                    }
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition active:scale-[0.97]',
                      !hasScript || qaVerdict === 'fail' || (scriptReport !== null && !scriptReport.passed)
                        ? 'hub-cta-gold bg-gradient-to-r from-[#e2b354] via-[#f2d388] to-[#d9a23e] text-[#090a0d] shadow-[0_8px_20px_-8px_rgba(226,179,84,0.7)] hover:brightness-110'
                        : 'border border-sky-500/35 bg-sky-500/15 font-medium text-sky-200 hover:bg-sky-500/25'
                    )}
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    {dryRunPreview
                      ? '演练：AI 生成并质检'
                      : !hasScript
                      ? 'AI 生成剧本并自动质检'
                      : qaVerdict === 'fail'
                      ? 'AI 按质检意见修订并重检'
                      : 'AI 精修并自动质检'}
                  </button>

                  {hasScript && (
                    <button
                      type="button"
                      disabled={qaDisabled}
                      onClick={onTriggerAiQa}
                      title={
                        scriptReport && !scriptReport.passed
                          ? '请先修复剧本红线/时长/字数报错'
                          : '仅对当前剧本运行独立会话质检（适合手动修改保存后）'
                      }
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition disabled:cursor-not-allowed disabled:opacity-45',
                        qaIsPrimary
                          ? 'bg-[#e2b354] font-semibold text-[#090a0d] hover:brightness-110'
                          : 'border border-white/[0.14] bg-white/[0.04] font-medium text-zinc-200 hover:bg-white/[0.09]'
                      )}
                    >
                      {qaDisabled ? (
                        <Lock className="h-3.5 w-3.5" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5" />
                      )}
                      {dryRunPreview ? '演练：仅独立质检' : '仅重跑独立质检'}
                    </button>
                  )}
                </>
              );
            })()}
          </div>
        </div>

        {/* Compact Duration Spec Selector (65-70s / 90s / 120s) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-zinc-400">单集目标时长：</span>
            <div className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-[#0b0c10] p-0.5">
              {SCRIPT_SPEC_OPTIONS.map((spec) => {
                const active = episode.scriptSpec === spec;
                return (
                  <button
                    key={spec}
                    type="button"
                    disabled={settingsSaving}
                    onClick={() => void onUpdateSettings({ scriptSpec: spec })}
                    className={cn(
                      'rounded-full px-3 py-1 font-mono text-xs tabular-nums transition disabled:opacity-60',
                      active
                        ? 'bg-[#e2b354] font-semibold text-[#090a0d]'
                        : 'text-zinc-400 hover:text-zinc-100'
                    )}
                  >
                    {SCRIPT_SPEC_LABELS[spec]}
                  </button>
                );
              })}
            </div>
          </div>
          {settingsSaving && <span className="font-mono text-[#e2b354]">正在同步时长规格…</span>}
        </div>

        {scriptFile?.conflictMessage && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/15 px-3 py-2 text-xs text-[#FCA5A5]">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {scriptFile.conflictMessage}
            </span>
            {scriptRelPath && (
              <button
                type="button"
                onClick={() => void onReloadFile(scriptRelPath)}
                className="rounded border border-[#EF4444]/40 bg-[#EF4444]/20 px-2.5 py-1 text-xs font-medium text-white"
              >
                刷新最新内容
              </button>
            )}
          </div>
        )}
      </div>

      {/* Split Workspace: Left 7 Script | Right 5 Isolated QA */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
        {/* Left 7 cols */}
        <div className="overflow-y-auto border-b border-white/[0.08] p-4 sm:p-6 lg:col-span-7 lg:border-b-0 lg:border-r scrollbar-thin">
          {scriptFile?.loading ? (
            <div className="py-16 text-center font-mono text-xs text-zinc-400">
              正在加载剧本内容…
            </div>
          ) : viewMode === 'source' ? (
            <MarkdownSourceEditor
              value={scriptContent}
              readOnly={scriptFile?.readOnly}
              onChange={(v) => scriptRelPath && onEditContent(scriptRelPath, v)}
              onSaveShortcut={() => scriptRelPath && void onSaveFile(scriptRelPath)}
              minHeightClass="min-h-[65vh]"
            />
          ) : !scriptContent.trim() ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.14] bg-[#0d0e13]/70 px-6 py-16 text-center">
              <Sparkles className="h-8 w-8 text-[#e2b354]/70" />
              <h3 className="mt-3 text-base font-semibold text-white">尚未生成本集剧本</h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-400">
                点击下方按钮将由 AI 自动分两步完成：先撰写卡秒剧本，再开独立新会话终审质检，全程无需手动点质检。
              </p>
              <button
                type="button"
                onClick={() => onTriggerAiRewrite()}
                className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-[#e2b354] px-5 py-2 text-xs font-semibold text-[#090a0d] transition hover:brightness-110"
              >
                <Wand2 className="h-3.5 w-3.5" />
                AI 生成剧本并自动质检
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {beatGroups.map((group, gIdx) => (
                <div
                  key={`${group.title}-${gIdx}`}
                  className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0d0e13]/90"
                >
                  <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-4 py-2.5">
                    <span className="text-xs font-semibold text-[#edd08a]">{group.title}</span>
                    <span className="font-mono text-xs text-zinc-400">
                      {group.lines.length} 行
                    </span>
                  </div>
                  <div className="divide-y divide-white/[0.04] p-2">
                    {group.lines.map((line) => {
                      const lineIssues = issueByLine.get(line.lineNo) ?? [];
                      const hasError = lineIssues.some((i) => i.severity === 'error');
                      const hasWarn = lineIssues.some((i) => i.severity === 'warn');
                      const isPulsing = pulseLineNo === line.lineNo;

                      return (
                        <div
                          key={line.lineNo}
                          id={`script-line-${line.lineNo}`}
                          className={cn(
                            'rounded-lg px-3 py-2 text-xs leading-relaxed transition',
                            hasError
                              ? 'border border-[#EF4444]/40 bg-[#EF4444]/10 text-zinc-100'
                              : hasWarn
                              ? 'border border-[#e2b354]/40 bg-[#e2b354]/10 text-zinc-100'
                              : 'border border-transparent text-zinc-200',
                            isPulsing && 'pulse-line'
                          )}
                        >
                          {line.kind === 'table' && line.tableRows && line.tableRows.length > 0 ? (
                            <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#090a0e]">
                              <table className="w-full border-collapse text-left text-xs">
                                <thead>
                                  <tr className="border-b border-white/[0.08] bg-white/[0.04] text-zinc-300">
                                    {line.tableRows[0].map((cell, ci) => (
                                      <th key={ci} className="whitespace-nowrap px-3 py-2 font-semibold">
                                        {cell}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-white/[0.05]">
                                  {line.tableRows.slice(1).map((row, ri) => (
                                    <tr key={ri} className="hover:bg-white/[0.02]">
                                      {row.map((cell, ci) => (
                                        <td key={ci} className="px-3 py-1.5 text-zinc-200">
                                          {cell}
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ) : (
                          <div className="flex items-start gap-2.5">
                            <span className="w-7 shrink-0 pt-0.5 font-mono text-xs tabular-nums text-zinc-500">
                              L{line.lineNo}
                            </span>
                            <div className="min-w-0 flex-1">
                              {line.speaker ? (
                                <span>
                                  <strong
                                    className={cn(
                                      'mr-1.5 font-semibold',
                                      line.kind === 'action' ? 'text-sky-300' : 'text-[#edd08a]'
                                    )}
                                  >
                                    {line.speaker}：
                                  </strong>
                                  <span>{line.text}</span>
                                </span>
                              ) : (
                                <span
                                  className={cn(
                                    line.kind === 'action' ? 'text-zinc-400' : 'text-zinc-200'
                                  )}
                                >
                                  {line.text}
                                </span>
                              )}

                              {lineIssues.length > 0 && (
                                <div className="mt-1.5 space-y-1">
                                  {lineIssues.map((iss, idx) => (
                                    <div
                                      key={idx}
                                      className={cn(
                                        'flex items-center gap-1.5 text-xs',
                                        iss.severity === 'error'
                                          ? 'text-[#FCA5A5]'
                                          : 'text-[#f2d898]'
                                      )}
                                    >
                                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                      <span>
                                        [{iss.rule}] {iss.message}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right 5 cols: Isolated QA */}
        <div className="space-y-4 overflow-y-auto bg-[#0b0c10] p-4 sm:p-6 lg:col-span-5 scrollbar-thin">
          {/* Isolation Banner */}
          <div className="flex items-start gap-3 rounded-xl border border-purple-500/30 bg-purple-500/[0.08] p-3.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-purple-500/20 text-purple-300">
              <Lock className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-semibold text-purple-200">
                  编审分离 · 独立会话质检 AI
                </h3>
                <span className="rounded bg-purple-500/20 px-1.5 py-0.5 font-mono text-xs text-purple-300">
                  Isolated
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                虽然与剧本同屏展示（免切页），但质检仍由全新隔离会话执行，严格挂载只读合规红线与卡秒规则。
              </p>
            </div>
          </div>

          {/* Verdict & Circuit Breaker Card */}
          <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#13151c] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-zinc-200">当前终审结论</span>
                <span
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-xs font-bold',
                    qaVerdict === 'pass'
                      ? 'border-[#34D399]/40 bg-[#34D399]/15 text-[#6EE7B7]'
                      : qaVerdict === 'fail'
                      ? 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]'
                      : 'border-white/15 bg-white/[0.06] text-zinc-300'
                  )}
                >
                  {qaVerdict === 'pass'
                    ? 'PASS · 已通过'
                    : qaVerdict === 'fail'
                    ? 'FAIL · 需修改'
                    : '待质检'}
                </span>
              </div>
              <span className="font-mono text-xs tabular-nums text-zinc-300">
                已打回 <strong className={tripped ? 'text-[#FCA5A5]' : 'text-[#edd08a]'}>{episode.qaRejectCount} / {maxRetries}</strong> 次
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="grid grid-cols-3 gap-1.5">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className={cn(
                      'h-1.5 rounded-full',
                      tripped
                        ? 'bg-[#EF4444]'
                        : i <= episode.qaRejectCount
                        ? 'bg-[#e2b354]'
                        : 'bg-white/[0.08]'
                    )}
                  />
                ))}
              </div>
              <div className="text-xs text-zinc-400">
                超过 3 次（第 4 次不同内容 FAIL）自动触发熔断拦截。
              </div>
            </div>

            {/* Circuit Breaker Override Form */}
            {tripped && (
              <form
                onSubmit={handleOverrideCircuit}
                className="space-y-2 rounded-lg border border-[#EF4444]/45 bg-[#EF4444]/10 p-3"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#FCA5A5]">
                  <AlertOctagon className="h-4 w-4 shrink-0" />
                  已触发自动熔断，请输入人工放行/重置原因
                </div>
                <input
                  type="text"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="填写解除熔断原因…"
                  className="w-full rounded-lg border border-[#EF4444]/40 bg-[#0b0c10] px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-[#EF4444]"
                />
                <button
                  type="submit"
                  disabled={overriding}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#EF4444] py-1.5 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {overriding ? '处理中…' : '人工解除熔断'}
                </button>
              </form>
            )}

            {/* 3 Core Metrics */}
            <div className="grid grid-cols-3 gap-2 pt-1">
              <div className="rounded-lg border border-white/[0.06] bg-[#0d0e13] p-2.5 text-center">
                <div className="text-xs text-zinc-400">红线禁词</div>
                <div
                  className={cn(
                    'mt-0.5 font-mono text-sm font-bold tabular-nums',
                    redlineCount > 0 ? 'text-[#FCA5A5]' : 'text-[#6EE7B7]'
                  )}
                >
                  {redlineCount} 处
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-[#0d0e13] p-2.5 text-center">
                <div className="text-xs text-zinc-400">卡秒时长</div>
                <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-zinc-100">
                  {scriptReport ? `${scriptReport.totalDurationSec.toFixed(1)}s` : '—'}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-[#0d0e13] p-2.5 text-center">
                <div className="text-xs text-zinc-400">动作密度</div>
                <div
                  className={cn(
                    'mt-0.5 font-mono text-sm font-bold tabular-nums',
                    !scriptReport
                      ? 'text-zinc-300'
                      : scriptReport.actionDensity.passed
                      ? 'text-[#6EE7B7]'
                      : 'text-[#edd08a]'
                  )}
                >
                  {scriptReport ? `${scriptReport.actionDensity.actionCount} 处` : '—'}
                </div>
              </div>
            </div>
          </div>

          {/* Issue Annotations List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-zinc-200">
                质检批注（{scriptReport?.issues.length ?? 0} 条）
              </h4>
              <span className="text-xs text-zinc-400">支持定位与 AI 定向修稿</span>
            </div>

            {!scriptReport || scriptReport.issues.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#13151c] p-4 text-xs text-zinc-300">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
                <span>
                  {scriptContent.trim()
                    ? '自动校验暂未发现问题，可点击上方「仅重跑独立质检」或「AI 精修并自动质检」完成终审。'
                    : '暂无剧本内容，生成剧本后将自动展示校验批注。'}
                </span>
              </div>
            ) : (
              <div className="space-y-2">
                {scriptReport.issues.map((issue, idx) => (
                  <div
                    key={`${issue.rule}-${issue.lineNo ?? idx}`}
                    className={cn(
                      'space-y-2 rounded-xl border p-3 text-xs',
                      issue.severity === 'error'
                        ? 'border-[#EF4444]/35 bg-[#EF4444]/[0.08]'
                        : 'border-[#e2b354]/35 bg-[#e2b354]/[0.08]'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono font-semibold text-zinc-100">
                        [{issue.rule}]
                        {issue.lineNo ? ` · 第 ${issue.lineNo} 行` : ''}
                      </span>
                      <span
                        className={cn(
                          'shrink-0 rounded px-1.5 py-0.5 text-xs',
                          issue.severity === 'error'
                            ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                            : 'bg-[#e2b354]/20 text-[#edd08a]'
                        )}
                      >
                        {issue.severity === 'error' ? '阻断' : '提醒'}
                      </span>
                    </div>
                    <p className="leading-relaxed text-zinc-200">{issue.message}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {issue.lineNo && (
                        <button
                          type="button"
                          onClick={() => locateLine(issue.lineNo)}
                          className="rounded border border-white/15 bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.12]"
                        >
                          定位台词
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          onTriggerAiRewrite(
                            `请定向修复以下质检问题，尽量保留其他已过审台词：\n[${issue.rule}] ${
                              issue.lineNo ? `第${issue.lineNo}行 ` : ''
                            }${issue.message}`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-300 transition hover:bg-sky-500/25"
                      >
                        <Wand2 className="h-3 w-3" />
                        AI 定向修稿
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Collapsible QA Report Source Editor */}
          <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#13151c]">
            <button
              type="button"
              onClick={() => setQaSourceOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-zinc-200 transition hover:bg-white/[0.03]"
            >
              <span className="flex items-center gap-2">
                <span>独立质检报告源码</span>
                {qaDirty && (
                  <span className="h-2 w-2 rounded-full bg-[#e2b354]" title="有未保存改动" />
                )}
              </span>
              {qaSourceOpen ? (
                <ChevronUp className="h-4 w-4 text-zinc-400" />
              ) : (
                <ChevronDown className="h-4 w-4 text-zinc-400" />
              )}
            </button>
            {qaSourceOpen && (
              <div className="space-y-3 border-t border-white/[0.08] p-3">
                <FileEditorHeader
                  relPath={qaRelPath}
                  readOnly={qaFile?.readOnly}
                  dirty={qaDirty}
                  saving={qaFile?.saving}
                  conflictMessage={qaFile?.conflictMessage}
                  mode={qaSourceMode}
                  onModeChange={setQaSourceMode}
                  onSave={qaRelPath ? () => void onSaveFile(qaRelPath) : undefined}
                  onReload={qaRelPath ? () => void onReloadFile(qaRelPath) : undefined}
                />
                {qaSourceMode === 'visual' ? (
                  <div className="max-h-[300px] overflow-y-auto rounded-lg border border-white/[0.06] bg-[#0b0c10] p-4 scrollbar-thin">
                    <MarkdownViewer content={qaContent} />
                  </div>
                ) : (
                  <MarkdownSourceEditor
                    value={qaContent}
                    readOnly={qaFile?.readOnly}
                    onChange={(v) => qaRelPath && onEditContent(qaRelPath, v)}
                    onSaveShortcut={() => qaRelPath && void onSaveFile(qaRelPath)}
                    minHeightClass="min-h-[240px]"
                  />
                )}
              </div>
            )}
          </div>

          {/* Sync Downstream */}
          <div className="border-t border-white/[0.08] pt-3">
            <button
              type="button"
              onClick={onSyncToCanvas}
              className={cn(
                'flex w-full items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-semibold transition',
                qaVerdict === 'pass'
                  ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'border-white/[0.14] bg-white/[0.05] text-zinc-200 hover:bg-white/[0.1]'
              )}
            >
              <ArrowRightCircle className="h-4 w-4" />
              {qaVerdict === 'pass' ? '质检通过 → 同步至画布查看分镜' : '返回画布'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
