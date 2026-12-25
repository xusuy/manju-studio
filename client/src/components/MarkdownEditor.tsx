import React from 'react';
import { AlertTriangle, Code2, Eye, Lock, RefreshCw, Save } from 'lucide-react';
import { cn } from '../utils/format';

interface FileEditorHeaderProps {
  relPath?: string;
  readOnly?: boolean;
  dirty?: boolean;
  saving?: boolean;
  conflictMessage?: string | null;
  mode: 'visual' | 'source';
  onModeChange: (mode: 'visual' | 'source') => void;
  onSave?: () => void;
  onReload?: () => void;
  extraRight?: React.ReactNode;
}

export const FileEditorHeader: React.FC<FileEditorHeaderProps> = ({
  relPath,
  readOnly,
  dirty,
  saving,
  conflictMessage,
  mode,
  onModeChange,
  onSave,
  onReload,
  extraRight,
}) => {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0D0E12] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="inline-flex rounded-md border border-white/[0.1] bg-white/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => onModeChange('visual')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-[13px] font-medium transition',
                mode === 'visual'
                  ? 'bg-[#E5A93C]/20 text-[#F3C363]'
                  : 'text-zinc-300 hover:text-white'
              )}
            >
              <Eye className="h-3.5 w-3.5" />
              专属视图
            </button>
            <button
              type="button"
              onClick={() => onModeChange('source')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-[13px] font-medium transition',
                mode === 'source'
                  ? 'bg-[#E5A93C]/20 text-[#F3C363]'
                  : 'text-zinc-300 hover:text-white'
              )}
            >
              <Code2 className="h-3.5 w-3.5" />
              Markdown 源码
            </button>
          </div>
          {relPath && (
            <span className="hidden truncate font-mono text-xs text-zinc-400 sm:inline">
              {relPath}
            </span>
          )}
          {readOnly && (
            <span className="inline-flex items-center gap-1 rounded border border-[#EF4444]/35 bg-[#EF4444]/15 px-2 py-0.5 text-xs text-[#FCA5A5]">
              <Lock className="h-3 w-3" />
              只读锁定
            </span>
          )}
          {dirty && !readOnly && (
            <span className="inline-flex items-center gap-1 rounded border border-[#E5A93C]/35 bg-[#E5A93C]/15 px-2 py-0.5 text-xs text-[#F3C363]">
              未保存
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {extraRight}
          {onReload && (
            <button
              type="button"
              onClick={onReload}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-white/[0.04] px-2.5 py-1.5 text-[13px] text-zinc-200 transition hover:bg-white/[0.1]"
              title="重新从磁盘读取"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </button>
          )}
          {onSave && !readOnly && (
            <button
              type="button"
              onClick={onSave}
              disabled={saving || !dirty}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition',
                dirty
                  ? 'bg-[#E5A93C] text-[#09090B] hover:brightness-110'
                  : 'border border-white/[0.1] bg-white/[0.04] text-zinc-400'
              )}
              title="Ctrl+S 保存"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? '保存中…' : '保存'}
            </button>
          )}
        </div>
      </div>

      {conflictMessage && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/15 px-3.5 py-2.5 text-[13px] text-[#FCA5A5]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{conflictMessage}</span>
          </div>
          {onReload && (
            <button
              type="button"
              onClick={onReload}
              className="rounded border border-[#EF4444]/40 bg-[#EF4444]/20 px-3 py-1 text-xs font-medium text-white transition hover:bg-[#EF4444]/30"
            >
              刷新最新内容
            </button>
          )}
        </div>
      )}
    </div>
  );
};

interface MarkdownSourceEditorProps {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  onSaveShortcut?: () => void;
  minHeightClass?: string;
  placeholder?: string;
}

export const MarkdownSourceEditor: React.FC<MarkdownSourceEditorProps> = ({
  value,
  onChange,
  readOnly,
  onSaveShortcut,
  minHeightClass = 'min-h-[360px]',
  placeholder = '在此编辑 Markdown 内容…（Ctrl+S 保存）',
}) => {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      readOnly={readOnly}
      spellCheck={false}
      placeholder={placeholder}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          e.stopPropagation();
          onSaveShortcut?.();
        }
      }}
      className={cn(
        'w-full resize-none rounded-lg border border-white/[0.1] bg-[#0B0C10] p-4 font-mono text-sm leading-7 text-zinc-100 outline-none transition focus:border-[#E5A93C]/60 scrollbar-thin',
        readOnly && 'cursor-not-allowed opacity-75',
        minHeightClass
      )}
    />
  );
};
