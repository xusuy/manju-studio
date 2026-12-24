import React, { useEffect, useState } from 'react';
import { CheckCircle2, Database, FileText, ListChecks } from 'lucide-react';
import { api } from '../../api/client';
import { cn } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

export const Step6LedgerPanel: React.FC<StepPanelProps> = ({
  projectId,
  seasonId,
  episode,
  stepSummary,
  fileState,
  filesMap,
  onEnsureFile,
  onEditContent,
  onSaveFile,
  onReloadFile,
  onRefreshEpisode,
  validationVersion = 0,
}) => {
  const { pushToast } = useToast();
  const triFiles = [
    {
      id: 'ledger',
      label: '06_实时状态账本.json',
      relPath: '状态库/06_实时状态账本.json',
      Icon: Database,
    },
    {
      id: 'pool',
      label: '07_本季单元点子池与暗线排期.md',
      relPath: `分季生产/${episode.seasonId}/07_本季单元点子池与暗线排期.md`,
      Icon: ListChecks,
    },
    {
      id: 'progress',
      label: 'PROGRESS.md',
      relPath: 'PROGRESS.md',
      Icon: FileText,
    },
  ] as const;

  const [activeTab, setActiveTab] = useState<'ledger' | 'pool' | 'progress'>('ledger');
  const [mode, setMode] = useState<'visual' | 'source'>('source');
  const [marking, setMarking] = useState(false);

  const activeFile = triFiles.find((f) => f.id === activeTab)!;
  const activeEntryExists = Boolean(filesMap?.[activeFile.relPath]);

  useEffect(() => {
    if (!activeEntryExists) {
      onEnsureFile?.(activeFile.relPath);
    }
  }, [activeFile.relPath, activeEntryExists, validationVersion, onEnsureFile]);

  const currentBuf =
    filesMap?.[activeFile.relPath] ??
    (fileState?.relPath === activeFile.relPath ? fileState : undefined);

  const currentContent = currentBuf?.content ?? '';
  const currentReadOnly = currentBuf?.readOnly;
  const currentDirty = Boolean(currentBuf && currentBuf.content !== currentBuf.savedContent);

  const hasAnyDirty = triFiles.some((f) => {
    const entry = filesMap?.[f.relPath];
    return Boolean(entry && entry.content !== entry.savedContent);
  });

  const handleMarkDone = async (completed: boolean) => {
    if (completed && hasAnyDirty) {
      pushToast({
        tone: 'warn',
        title: '请先保存所有已修改文件后再确认回写',
      });
      return;
    }
    setMarking(true);
    try {
      await api.markStep(projectId, seasonId, episode.episodeId, {
        step: 6,
        completed,
      });
      pushToast({
        tone: 'success',
        title: completed ? '三文件回写已确认，已解锁下一集' : '已取消回写完成标记',
      });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '操作失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setMarking(false);
    }
  };

  const completed = stepSummary.status === 'completed';

  return (
    <div className="space-y-6">
      {/* Minimal tri-file underline tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-white/[0.07]">
        {triFiles.map(({ id, label, relPath, Icon }) => {
          const active = activeTab === id;
          const entry = filesMap?.[relPath];
          const isDirty = Boolean(entry && entry.content !== entry.savedContent);
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={cn(
                'relative inline-flex items-center gap-2 px-3.5 py-2.5 text-xs transition',
                active ? 'text-[#E2B354]' : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-mono text-[11px]">{label}</span>
              {isDirty && (
                <span
                  className="h-1.5 w-1.5 rounded-full bg-[#E2B354]"
                  title="有未保存修改"
                />
              )}
              {active && (
                <span className="absolute inset-x-2 bottom-0 h-[1.5px] bg-[#E2B354]" />
              )}
            </button>
          );
        })}
      </div>

      <FileEditorHeader
        relPath={activeFile.relPath}
        readOnly={currentReadOnly}
        dirty={currentDirty}
        saving={currentBuf?.saving}
        conflictMessage={currentBuf?.conflictMessage}
        mode={mode}
        onModeChange={setMode}
        onSave={() => void onSaveFile(activeFile.relPath)}
        onReload={() => void onReloadFile(activeFile.relPath)}
      />

      {currentBuf?.loading ? (
        <div className="py-12 text-center font-mono text-xs text-zinc-500">
          正在加载文件…
        </div>
      ) : mode === 'visual' && !activeFile.relPath.endsWith('.json') ? (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0D0E13]/85 p-6">
          <MarkdownViewer content={currentContent} />
        </div>
      ) : (
        <MarkdownSourceEditor
          value={currentContent}
          readOnly={currentReadOnly}
          onChange={(v) => onEditContent(activeFile.relPath, v)}
          onSaveShortcut={() => void onSaveFile(activeFile.relPath)}
          minHeightClass="min-h-[380px]"
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-5">
        <div className="text-xs text-zinc-400">
          {!completed && hasAnyDirty ? (
            <span className="text-[#E2B354]">请先保存所有已修改文件后再确认回写</span>
          ) : completed ? (
            <span className="text-[#34D399]">三文件回写已完成，可以开启下一集生产。</span>
          ) : (
            '核对账本、点子池与 PROGRESS.md 全部更新后，确认解锁下一集。'
          )}
        </div>
        <button
          type="button"
          disabled={marking || (!completed && hasAnyDirty)}
          onClick={() => void handleMarkDone(!completed)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full px-5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45',
            completed
              ? 'border border-[#34D399]/30 bg-[#34D399]/10 text-[#34D399] hover:bg-[#34D399]/20'
              : 'bg-[#E2B354] text-[#060608] hover:brightness-110'
          )}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {completed ? '已完成回写（点击撤销）' : '确认三文件回写完成'}
        </button>
      </div>
    </div>
  );
};
