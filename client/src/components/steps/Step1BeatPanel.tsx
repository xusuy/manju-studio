import React, { useState } from 'react';
import { CheckCircle2, Sparkles, Undo2 } from 'lucide-react';
import { api } from '../../api/client';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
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
}) => {
  const { pushToast } = useToast();
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;
  const approved =
    stepSummary.gateStatus === 'approved' ||
    stepSummary.gateStatus === 'legacy_inferred';

  const handleGate = async (nextApproved: boolean) => {
    setSubmitting(true);
    try {
      await api.approveBeat(projectId, seasonId, episode.episodeId, {
        approved: nextApproved,
        note: note.trim() || undefined,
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
      />

      {fileState?.loading ? (
        <div className="py-10 text-center text-xs text-zinc-500">正在加载节拍表…</div>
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

      {/* Pinned Human Gate Bar */}
      <div
        className={
          approved
            ? 'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#22C55E]/30 bg-[#22C55E]/[0.07] p-4'
            : 'space-y-3 rounded-xl border border-[#E5A93C]/45 bg-[#E5A93C]/[0.09] p-4'
        }
      >
        {approved ? (
          <>
            <div className="flex items-center gap-2.5 text-sm text-[#4ADE80]">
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
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs text-zinc-200 transition hover:bg-white/10 disabled:opacity-60"
            >
              <Undo2 className="h-3.5 w-3.5" />
              撤销拍板
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 text-xs font-medium text-[#F3C363]">
              <Sparkles className="h-4 w-4" />
              人工拍板闸门：确认本集核心笑点与 4 拍结构无误后，方可解锁 Step 2 剧本创作
            </div>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="可选：填写拍板备注（例如：第 3 拍反转再狠一点）"
                className="flex-1 rounded-lg border border-[#E5A93C]/30 bg-[#0D0E12] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-[#E5A93C]"
              />
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleGate(true)}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#09090B] transition hover:brightness-110 disabled:opacity-60"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {submitting ? '提交中…' : '确认核心笑点，拍板解锁 Step 2'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
