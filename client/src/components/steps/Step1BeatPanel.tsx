import React, { useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, Sparkles, Undo2 } from 'lucide-react';
import { RHYTHM_MODE_CONFIG } from '@manju/shared';
import { api } from '../../api/client';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { RhythmModeBar } from '../RhythmModeBar';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

export const Step1BeatPanel: React.FC<StepPanelProps> = ({
  projectId,
  seasonId,
  episode,
  stepSummary,
  fileState,
  onEditContent,
  onSaveFile,
  onReloadFile,
  onRefreshEpisode,
  onUpdateSettings,
  settingsSaving = false,
}) => {
  const { pushToast } = useToast();
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [planning, setPlanning] = useState(false);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const hasContent = Boolean(content.trim());
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;
  const hasConflict = Boolean(fileState?.conflictMessage);
  const notReady = !fileState || fileState.loading;
  const missingSha = Boolean(fileState && fileState.exists && !fileState.sha256);
  const blockedReason = notReady
    ? '正在加载节拍表，请稍候后再拍板'
    : missingSha
    ? '节拍表校验信息缺失，请先刷新最新内容'
    : dirty
    ? '当前节拍表存在未保存修改，请先保存后再拍板'
    : fileState?.saving
    ? '正在保存文件，请稍候…'
    : hasConflict
    ? '存在 SHA 版本冲突，请先刷新最新内容'
    : settingsSaving
    ? '正在同步节奏设置，请稍候…'
    : null;

  const approved =
    stepSummary.gateStatus === 'approved' ||
    stepSummary.gateStatus === 'legacy_inferred';

  const handleGate = async (nextApproved: boolean) => {
    if (nextApproved && blockedReason) {
      pushToast({ tone: 'warn', title: blockedReason });
      return;
    }
    setSubmitting(true);
    try {
      await api.approveBeat(projectId, seasonId, episode.episodeId, {
        approved: nextApproved,
        note: note.trim() || undefined,
        expectedSha256: nextApproved ? fileState?.sha256 || undefined : undefined,
      });
      setNote('');
      pushToast({
        tone: 'success',
        title: nextApproved ? '已拍板解锁 Step 2 卡秒剧本' : '已撤销人工拍板',
      });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '拍板操作失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleAutoPlan = async (overwrite: boolean) => {
    if (planning) return;
    if (overwrite) {
      const ok = window.confirm(
        '当前节拍表已有内容，重新按大纲规划将覆盖现有节拍草案。确定继续吗？'
      );
      if (!ok) return;
    }

    setPlanning(true);
    try {
      const res = await api.autoPlanBeat(
        projectId,
        seasonId,
        episode.episodeId,
        overwrite ? { overwrite: true } : undefined
      );
      const modeLabel =
        RHYTHM_MODE_CONFIG[res.suggestedRhythmMode]?.label ??
        res.suggestedRhythmMode;
      pushToast({
        tone: 'success',
        title: `已按大纲生成《${res.title}》节拍草案（自动推荐：${modeLabel}）`,
        description: res.sourceSummary || undefined,
      });
      const targetRelPath = res.relPath || relPath;
      if (targetRelPath) {
        await onReloadFile(targetRelPath);
      }
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: overwrite ? '重新规划失败' : '自动规划节拍失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setPlanning(false);
    }
  };

  return (
    <div className="space-y-6">
      <RhythmModeBar
        rhythmMode={episode.rhythmMode}
        scriptSpec={episode.scriptSpec}
        saving={settingsSaving}
        onChangeMode={(rhythmMode) => void onUpdateSettings?.({ rhythmMode })}
        onChangeSpec={(scriptSpec) => void onUpdateSettings?.({ scriptSpec })}
      />

      {/* Auto-Plan Beat Bar */}
      {!fileState?.loading && !hasContent ? (
        <div className="rounded-2xl border border-[#E2B354]/35 bg-gradient-to-br from-[#E2B354]/[0.1] via-[#0D0E13] to-[#0D0E13] p-6 sm:p-7">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 font-mono text-xs uppercase tracking-[0.16em] text-[#E2B354]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>AUTO BEAT PLANNER</span>
              </div>
              <h2 className="font-display text-xl font-semibold tracking-[0.03em] text-white">
                按剧集大纲自动规划本集节拍
              </h2>
              <p className="max-w-xl text-sm leading-7 text-zinc-200">
                无需自己绞尽脑汁想笑点——平台将自动读取本剧总蓝图、单元点子池与实时状态账本，为您自动确定本集单元、节奏模式与完整节拍草案。
              </p>
            </div>
            <button
              type="button"
              disabled={planning}
              onClick={() => void handleAutoPlan(false)}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-[#E2B354] px-6 py-3 text-sm font-semibold text-[#060608] shadow-amber-glow transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-55"
            >
              {planning ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {planning ? '正在按大纲规划…' : '✦ 按剧集大纲自动规划本集节拍'}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-[#0D0E13]/85 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2 text-[13px] text-zinc-200">
            <Sparkles className="h-4 w-4 shrink-0 text-[#E2B354]" />
            <span className="truncate">
              已就绪：可基于本剧总蓝图、单元点子池与实时状态账本重新生成节拍草案
            </span>
          </div>
          <button
            type="button"
            disabled={planning || fileState?.loading}
            onClick={() => void handleAutoPlan(true)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#E2B354]/40 bg-[#E2B354]/10 px-4 py-1.5 text-[13px] font-medium text-[#F2D898] transition hover:border-[#E2B354]/65 hover:bg-[#E2B354]/18 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {planning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {planning ? '重新规划中…' : '✦ 按大纲重新规划'}
          </button>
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
        <div className="py-14 text-center font-mono text-sm text-zinc-400">
          正在加载节拍表…
        </div>
      ) : mode === 'visual' ? (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0D0E13]/80 p-6 sm:p-8">
          <MarkdownViewer content={content} />
        </div>
      ) : (
        <MarkdownSourceEditor
          value={content}
          readOnly={fileState?.readOnly}
          onChange={(v) => relPath && onEditContent(relPath, v)}
          onSaveShortcut={() => relPath && void onSaveFile(relPath)}
          minHeightClass="min-h-[380px]"
        />
      )}

      {/* Restrained Human Gate Bar */}
      <div
        className={
          approved
            ? 'flex flex-wrap items-center justify-between gap-3 border-t border-[#34D399]/20 pt-5'
            : 'space-y-3 border-t border-[#E2B354]/25 pt-5'
        }
      >
        {approved ? (
          <>
            <div className="flex items-center gap-2.5 text-sm text-[#34D399]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span className="font-medium">
                {stepSummary.gateStatus === 'legacy_inferred'
                  ? '历史集已推断通过拍板（Step 2 已解锁）'
                  : '主创已拍板确认核心笑点（Step 2 已解锁）'}
              </span>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleGate(false)}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.04] px-4 py-2 text-[13px] text-zinc-200 transition hover:bg-white/[0.09] disabled:opacity-50"
            >
              <Undo2 className="h-4 w-4" />
              撤销拍板
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 text-[13px] text-[#E2B354]">
              <Sparkles className="h-4 w-4 shrink-0" />
              <span>
                {blockedReason ?? '核对自动规划的本集笑点与节奏无误后，一键拍板解锁 Step 2 剧本创作'}
              </span>
            </div>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="可选：拍板备注（例如：第 3 拍反转再狠一点）"
                className="flex-1 rounded-full border border-white/[0.14] bg-[#0D0E13] px-4 py-2.5 text-sm text-zinc-100 outline-none transition focus:border-[#E2B354]/60"
              />
              <button
                type="button"
                disabled={submitting || Boolean(blockedReason)}
                onClick={() => void handleGate(true)}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#E2B354] px-5 py-2.5 text-sm font-semibold text-[#060608] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <CheckCircle2 className="h-4 w-4" />
                {submitting ? '提交中…' : '确认拍板，解锁剧本'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
