import React, { useEffect, useState } from 'react';
import { BookOpen, Lock, ShieldCheck, X } from 'lucide-react';
import type { RuleFileItem } from '@manju/shared';
import { api } from '../api/client';
import { cn, formatBytes } from '../utils/format';
import { MarkdownViewer } from './MarkdownViewer';

interface RuleLibraryModalProps {
  open: boolean;
  projectId: string;
  onClose: () => void;
}

export const RuleLibraryModal: React.FC<RuleLibraryModalProps> = ({
  open,
  projectId,
  onClose,
}) => {
  const [rules, setRules] = useState<RuleFileItem[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [content, setContent] = useState<string>('');
  const [loadingList, setLoadingList] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !projectId) return;
    setLoadingList(true);
    setError(null);
    api
      .getProjectRules(projectId)
      .then((list) => {
        setRules(list);
        if (list.length > 0 && !selectedPath) {
          setSelectedPath(list[0].relPath);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : '读取规则库失败'))
      .finally(() => setLoadingList(false));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, projectId, onClose]);

  useEffect(() => {
    if (!open || !projectId || !selectedPath) return;
    setLoadingFile(true);
    api
      .readFile(projectId, selectedPath)
      .then((file) => setContent(file.content))
      .catch((err) =>
        setContent(`> 读取失败：${err instanceof Error ? err.message : '未知错误'}`)
      )
      .finally(() => setLoadingFile(false));
  }, [open, projectId, selectedPath]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="规则库只读阅览"
    >
      <div
        className="animate-cinema-in flex h-[84vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#181920] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#EF4444]/12 text-[#FCA5A5]">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">规则库与总控宪法</h2>
                <span className="inline-flex items-center gap-1 rounded border border-[#EF4444]/30 bg-[#EF4444]/10 px-1.5 py-0.5 text-[10.5px] text-[#FCA5A5]">
                  <Lock className="h-2.5 w-2.5" />
                  只读锁定
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">
                铁律与 AGENTS.md 受服务端写锁保护，仅支持阅览与最小挂载
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <aside className="w-64 shrink-0 overflow-y-auto border-r border-white/[0.08] bg-[#111216] p-3">
            {loadingList ? (
              <p className="p-3 text-xs text-zinc-500">正在加载清单…</p>
            ) : error ? (
              <p className="p-3 text-xs text-[#FCA5A5]">{error}</p>
            ) : (
              <div className="space-y-1">
                {rules.map((item) => {
                  const active = item.relPath === selectedPath;
                  return (
                    <button
                      key={item.relPath}
                      type="button"
                      onClick={() => setSelectedPath(item.relPath)}
                      className={cn(
                        'w-full rounded-lg border px-3 py-2 text-left transition',
                        active
                          ? 'border-[#E5A93C]/40 bg-[#E5A93C]/10 text-zinc-100'
                          : 'border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                          <BookOpen className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                          <span className="truncate">{item.name}</span>
                        </span>
                        <Lock className="h-3 w-3 shrink-0 text-[#EF4444]/70" />
                      </div>
                      <p className="mt-1 truncate font-mono text-[10px] text-zinc-500">
                        {formatBytes(item.size)} · {item.relPath}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <main className="min-w-0 flex-1 overflow-y-auto bg-[#0D0E12] p-6">
            {loadingFile ? (
              <p className="text-xs text-zinc-500">正在读取文档…</p>
            ) : (
              <MarkdownViewer content={content} />
            )}
          </main>
        </div>
      </div>
    </div>
  );
};
