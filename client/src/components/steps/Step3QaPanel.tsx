import React, { useState } from 'react';
import { AlertOctagon, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api } from '../../api/client';
import { cn } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

export const Step3QaPanel: React.FC<StepPanelProps> = ({
  projectId,
  seasonId,
  episode,
  stepSummary,
  fileState,
  onEditContent,
  onSaveFile,
  onReloadFile,
  onRefreshEpisode,
}) => {
  const { pushToast } = useToast();
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;
  const tripped = episode.circuitBreakerTripped;
  const maxRetries = episode.maxQaRetries || 3;

  const handleOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      pushToast({ tone: 'warn', title: '请输入解除熔断的人工审批原因' });
      return;
    }
    setSubmitting(true);
    try {
      await api.overrideCircuit(projectId, seasonId, episode.episodeId, {
        reason: reason.trim(),
      });
      setReason('');
      pushToast({
        tone: 'success',
        title: '已人工解除质检熔断',
      });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '解除熔断失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Separation & Circuit Breaker banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/[0.07] px-4 py-3">
        <div className="flex items-center gap-2.5 text-xs text-[#7DD3FC]">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>
            <strong>强制编审分离（独立会话）</strong>：终审质检必须使用全新 Agent 上下文，结合脚本核对字数与红线禁词。
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-zinc-400">熔断计数</span>
          <span
            className={cn(
              'rounded-full border px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums',
              tripped
                ? 'border-[#EF4444]/50 bg-[#EF4444]/20 text-[#FCA5A5]'
                : episode.qaRejectCount > 0
                ? 'border-[#E5A93C]/40 bg-[#E5A93C]/15 text-[#F3C363]'
                : 'border-[#22C55E]/30 bg-[#22C55E]/10 text-[#4ADE80]'
            )}
          >
            已打回 {episode.qaRejectCount} / {maxRetries} 次
          </span>
        </div>
      </div>

      {/* Circuit Breaker Tripped Form */}
      {tripped && (
        <form
          onSubmit={handleOverride}
          className="space-y-3 rounded-xl border border-[#EF4444]/50 bg-[#EF4444]/[0.1] p-4"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-[#FCA5A5]">
            <AlertOctagon className="h-4 w-4" />
            已触发自动熔断拦截（打回超过 {maxRetries} 次）
          </div>
          <p className="text-xs leading-relaxed text-zinc-300">
            为防止无限返工，流水线已自动锁定下游步骤。如需人工强行放行或重置质检，请填写明确理由。
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="填写人工解除熔断的原因…"
              className="flex-1 rounded-lg border border-[#EF4444]/40 bg-[#0D0E12] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-[#EF4444]"
            />
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#EF4444] px-4 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-60"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              {submitting ? '处理中…' : '人工解除熔断'}
            </button>
          </div>
        </form>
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
        <div className="py-10 text-center text-xs text-zinc-500">正在加载质检报告…</div>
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
        />
      )}
    </div>
  );
};
