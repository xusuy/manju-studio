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
          <div className="inline-flex rounded-md border border-white/[0.08] bg-white/[0.03] p-0.5">
            <button
              type="button"
              onClick={() => onModeChange('visual')}
              className={cn(
                'inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11.5px] font-medium transition',
                mode === 'visual'
                  ? 'bg-[#E5A93C]/20 text-[#F3C363]'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <Eye className="h-3 w-3" />
              专属视图
            </button>
            <button
              type="button"
              onClick={() => onModeChange('source')}
              className={cn(
                'inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11.5px] font-medium transition',
                mode === 'source'
                  ? 'bg-[#E5A93C]/20 text-[#F3C363]'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <Code2 className="h-3 w-3" />
              Markdown 源码
            </button>
          </div>
          {relPath && (
            <span className="hidden truncate font-mono text-[11px] text-zinc-500 sm:inline">
              {relPath}
            </span>
          )}
          {readOnly && (
            <span className="inline-flex items-center gap-1 rounded border border-[#EF4444]/30 bg-[#EF4444]/10 px-1.5 py-0.5 text-[10.5px] text-[#FCA5A5]">
              <Lock className="h-2.5 w-2.5" />
              只读锁定
            </span>
          )}
          {dirty && !readOnly && (
            <span className="inline-flex items-center gap-1 rounded border border-[#E5A93C]/30 bg-[#E5A93C]/10 px-1.5 py-0.5 text-[10.5px] text-[#F3C363]">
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
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[11.5px] text-zinc-300 transition hover:bg-white/[0.08]"
              title="重新从磁盘读取"
            >
              <RefreshCw className="h-3 w-3" />
              刷新
            </button>
          )}
          {onSave && !readOnly && (
            <button
              type="button"
              onClick={onSave}
              disabled={saving || !dirty}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition',
                dirty
                  ? 'bg-[#E5A93C] text-[#09090B] hover:brightness-110'
                  : 'border border-white/[0.08] bg-white/[0.03] text-zinc-500'
              )}
              title="Ctrl+S 保存"
            >
              <Save className="h-3 w-3" />
              {saving ? '保存中…' : '保存'}
            </button>
          )}
        </div>
      </div>

      {conflictMessage && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{conflictMessage}</span>
          </div>
          {onReload && (
            <button
              type="button"
              onClick={onReload}
              className="rounded border border-[#EF4444]/40 bg-[#EF4444]/20 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[#EF4444]/30"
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
        'w-full resize-y rounded-lg border border-white/[0.08] bg-[#0B0C10] p-4 font-mono text-[12.5px] leading-relaxed text-zinc-200 outline-none transition focus:border-[#E5A93C]/50',
        readOnly && 'cursor-not-allowed opacity-75',
        minHeightClass
      )}
    />
  );
};
