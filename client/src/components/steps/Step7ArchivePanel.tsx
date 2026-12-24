import React, { useState } from 'react';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { api } from '../../api/client';
import { cn, formatBytes } from '../../utils/format';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import { useToast } from '../Toast';
import type { StepPanelProps } from './types';

export const Step7ArchivePanel: React.FC<StepPanelProps> = ({
  projectId,
  seasonId,
  episode,
  stepSummary,
  fileState,
  onEditContent,
  onSaveFile,
  onReloadFile,
  onRefreshEpisode,
  onOpenLightbox,
}) => {
  const { pushToast } = useToast();
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [saving, setSaving] = useState(false);

  const relPath = stepSummary.primaryFileRelPath ?? fileState?.relPath ?? '';
  const content = fileState?.content ?? '';
  const dirty = fileState ? fileState.content !== fileState.savedContent : false;
  const done = episode.episodeArchiveDone;

  const toggleArchive = async () => {
    setSaving(true);
    try {
      await api.markStep(projectId, seasonId, episode.episodeId, {
        step: 7,
        completed: !done,
      });
      pushToast({
        tone: 'success',
        title: !done ? '已标记本集归档确权完成' : '已取消归档完成标记',
      });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '状态更新失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Shared Evidences Gallery */}
      <div className="rounded-2xl border border-white/[0.07] bg-[#0D0E13]/80 p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 font-display text-sm font-semibold tracking-[0.04em] text-zinc-100">
            <ShieldCheck className="h-4 w-4 text-[#34D399]" />
            项目级共享确权证物（{episode.projectSharedEvidences.length} 份）
          </div>
          <span className="font-mono text-[10.5px] tracking-[0.08em] text-zinc-500">红果预检 / 虚拟形象确权</span>
        </div>

        {episode.projectSharedEvidences.length === 0 ? (
          <p className="py-6 text-center text-xs text-zinc-500">
            暂未在确权证物库中检测到图片或 PDF 证物
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {episode.projectSharedEvidences.map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() =>
                  onOpenLightbox({
                    kind: ev.ext.toLowerCase() === '.pdf' ? 'pdf' : 'image',
                    url: ev.url,
                    title: ev.name,
                    relPath: ev.relPath,
                  })
                }
                className="group overflow-hidden rounded-lg border border-white/[0.08] bg-[#181920] text-left transition hover:border-[#E5A93C]/50"
              >
                <div className="aspect-video bg-black/40">
                  {ev.ext.toLowerCase() === '.pdf' ? (
                    <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                      PDF 证物
                    </div>
                  ) : (
                    <img
                      src={ev.url}
                      alt={ev.name}
                      className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                    />
                  )}
                </div>
                <div className="px-2.5 py-2">
                  <div className="truncate text-[11.5px] font-medium text-zinc-200">
                    {ev.name}
                  </div>
                  <div className="font-mono text-[10px] text-zinc-500">
                    {formatBytes(ev.size)}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Archive Guide */}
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

      {mode === 'visual' ? (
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

      {/* Archive Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-5">
        <div>
          <div className="text-xs font-medium text-zinc-100">本集归档完成开关</div>
          <p className="mt-0.5 text-[11.5px] text-zinc-500">
            确认预检截图与确权文件齐备后，标记本集全流程闭环。
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void toggleArchive()}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full px-5 py-2 text-xs font-semibold transition disabled:opacity-60',
            done
              ? 'border border-[#34D399]/35 bg-[#34D399]/12 text-[#34D399]'
              : 'bg-[#E2B354] text-[#060608] hover:brightness-110'
          )}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {done ? '已归档完成' : '标记本集归档完成'}
        </button>
      </div>
    </div>
  );
};
