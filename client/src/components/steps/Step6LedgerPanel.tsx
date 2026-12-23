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
  onEditContent,
  onSaveFile,
  onReloadFile,
  onRefreshEpisode,
}) => {
  const { pushToast } = useToast();
  const files = [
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
  const [subTabContent, setSubTabContent] = useState<Record<string, { content: string; sha256: string; savedContent: string; readOnly: boolean }>>({});
  const [loadingSub, setLoadingSub] = useState(false);
  const [marking, setMarking] = useState(false);

  const activeFile = files.find((f) => f.id === activeTab)!;
  const isPrimary = activeTab === 'ledger' && fileState?.relPath === activeFile.relPath;

  useEffect(() => {
    if (isPrimary) return;
    if (subTabContent[activeFile.relPath]) return;
    setLoadingSub(true);
    api
      .readFile(projectId, activeFile.relPath)
      .then((res) => {
        setSubTabContent((prev) => ({
          ...prev,
          [activeFile.relPath]: {
            content: res.content,
            savedContent: res.content,
            sha256: res.sha256,
            readOnly: res.readOnly,
          },
        }));
      })
      .catch(() => {
        // Silent fallback if season folder name differs
      })
      .finally(() => setLoadingSub(false));
  }, [projectId, activeFile.relPath, isPrimary]);

  const currentContent = isPrimary
    ? fileState?.content ?? ''
    : subTabContent[activeFile.relPath]?.content ?? '';
  const currentReadOnly = isPrimary
    ? fileState?.readOnly
    : subTabContent[activeFile.relPath]?.readOnly;
  const currentDirty = isPrimary
    ? Boolean(fileState && fileState.content !== fileState.savedContent)
    : Boolean(
        subTabContent[activeFile.relPath] &&
          subTabContent[activeFile.relPath].content !==
            subTabContent[activeFile.relPath].savedContent
      );

  const handleSubSave = async () => {
    const entry = subTabContent[activeFile.relPath];
    if (!entry) return;
    try {
      const res = await api.writeFile(projectId, {
        relPath: activeFile.relPath,
        content: entry.content,
        expectedSha256: entry.sha256,
      });
      setSubTabContent((prev) => ({
        ...prev,
        [activeFile.relPath]: {
          ...entry,
          savedContent: entry.content,
          sha256: res.sha256,
        },
      }));
      pushToast({ tone: 'success', title: `已保存 ${activeFile.label}` });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '保存失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const primaryDirty = Boolean(fileState && fileState.content !== fileState.savedContent);
  const hasAnyDirty =
    primaryDirty ||
    files.some((f) => {
      if (f.id === 'ledger' && fileState?.relPath === f.relPath) return false;
      const entry = subTabContent[f.relPath];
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
    <div className="space-y-4">
      {/* Tri-file writeback board */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {files.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={cn(
              'flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs transition',
              activeTab === id
                ? 'border-[#E5A93C]/50 bg-[#E5A93C]/12 text-[#F3C363]'
                : 'border-white/[0.08] bg-[#0D0E12] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
            )}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate font-mono text-[11px]">{label}</span>
          </button>
        ))}
      </div>

      <FileEditorHeader
        relPath={activeFile.relPath}
        readOnly={currentReadOnly}
        dirty={currentDirty}
        saving={isPrimary ? fileState?.saving : false}
        conflictMessage={isPrimary ? fileState?.conflictMessage : null}
        mode={mode}
        onModeChange={setMode}
        onSave={
          isPrimary
            ? () => void onSaveFile(activeFile.relPath)
            : () => void handleSubSave()
        }
        onReload={
          isPrimary ? () => void onReloadFile(activeFile.relPath) : undefined
        }
      />

      {loadingSub ? (
        <div className="py-10 text-center text-xs text-zinc-500">正在加载文件…</div>
      ) : mode === 'visual' && !activeFile.relPath.endsWith('.json') ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#0D0E12] p-5">
          <MarkdownViewer content={currentContent} />
        </div>
      ) : (
        <MarkdownSourceEditor
          value={currentContent}
          readOnly={currentReadOnly}
          onChange={(v) => {
            if (isPrimary) {
              onEditContent(activeFile.relPath, v);
            } else {
              setSubTabContent((prev) => ({
                ...prev,
                [activeFile.relPath]: {
                  ...(prev[activeFile.relPath] ?? {
                    sha256: '',
                    savedContent: '',
                    readOnly: false,
                  }),
                  content: v,
                },
              }));
            }
          }}
          onSaveShortcut={() =>
            isPrimary ? void onSaveFile(activeFile.relPath) : void handleSubSave()
          }
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#111216] p-4">
        <div className="text-xs text-zinc-300">
          {!completed && hasAnyDirty ? (
            <span className="font-medium text-[#F3C363]">
              请先保存所有已修改文件后再确认回写
            </span>
          ) : completed ? (
            '三文件回写已完成，可以开启下一集生产。'
          ) : (
            '核对账本、点子池与 PROGRESS.md 全部更新后，点击右侧按钮解锁下一集。'
          )}
        </div>
        <button
          type="button"
          disabled={marking || (!completed && hasAnyDirty)}
          onClick={() => void handleMarkDone(!completed)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed',
            completed
              ? 'border border-[#22C55E]/35 bg-[#22C55E]/15 text-[#4ADE80] hover:bg-[#22C55E]/25'
              : 'bg-[#E5A93C] text-[#09090B] hover:brightness-110'
          )}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {completed ? '已完成回写（点击撤销）' : '确认三文件回写完成，解锁下一集'}
        </button>
      </div>
    </div>
  );
};
