import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { FileEditorHeader, MarkdownSourceEditor } from '../MarkdownEditor';
import { MarkdownViewer } from '../MarkdownViewer';
import type { FileBufferState } from '../steps/types';

interface SourceEditorModalProps {
  open: boolean;
  title: string;
  relPath: string;
  fileState?: FileBufferState;
  initialMode?: 'visual' | 'source';
  onClose: () => void;
  onEditContent: (relPath: string, nextContent: string) => void;
  onSaveFile: (relPath: string) => Promise<void>;
  onReloadFile: (relPath: string) => Promise<void>;
  extraRight?: React.ReactNode;
}

export const SourceEditorModal: React.FC<SourceEditorModalProps> = ({
  open,
  title,
  relPath,
  fileState,
  initialMode = 'source',
  onClose,
  onEditContent,
  onSaveFile,
  onReloadFile,
  extraRight,
}) => {
  const [mode, setMode] = useState<'visual' | 'source'>(initialMode);
  const prevOpenRef = useRef(false);
  const prevRelPathRef = useRef(relPath);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    const pathChanged = open && relPath !== prevRelPathRef.current;
    if (justOpened || pathChanged) {
      setMode(initialMode);
    }
    prevOpenRef.current = open;
    prevRelPathRef.current = relPath;
  }, [open, relPath, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const isJson = relPath.toLowerCase().endsWith('.json');
  const content = fileState?.content ?? '';
  const dirty = Boolean(fileState && fileState.content !== fileState.savedContent);

  return (
    <div
      className="fixed inset-0 z-[105] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="animate-cinema-in flex h-[86vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0d0e13] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-white">{title}</h2>
            <div className="truncate font-mono text-xs text-zinc-400">{relPath}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1.5 text-zinc-300 transition hover:bg-white/10 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="shrink-0 border-b border-white/[0.06] px-5 py-3">
          <FileEditorHeader
            relPath={relPath}
            readOnly={fileState?.readOnly}
            dirty={dirty}
            saving={fileState?.saving}
            conflictMessage={fileState?.conflictMessage}
            mode={isJson ? 'source' : mode}
            onModeChange={(m) => {
              if (!isJson) setMode(m);
            }}
            onSave={() => void onSaveFile(relPath)}
            onReload={() => void onReloadFile(relPath)}
            extraRight={extraRight}
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 scrollbar-thin">
          {fileState?.loading ? (
            <div className="py-12 text-center font-mono text-xs text-zinc-400">
              正在加载文件内容…
            </div>
          ) : !isJson && mode === 'visual' ? (
            <div className="rounded-xl border border-white/[0.07] bg-[#07080b] p-6">
              <MarkdownViewer content={content} />
            </div>
          ) : (
            <MarkdownSourceEditor
              value={content}
              readOnly={fileState?.readOnly}
              onChange={(v) => onEditContent(relPath, v)}
              onSaveShortcut={() => void onSaveFile(relPath)}
              minHeightClass="min-h-[60vh]"
            />
          )}
        </div>
      </div>
    </div>
  );
};
