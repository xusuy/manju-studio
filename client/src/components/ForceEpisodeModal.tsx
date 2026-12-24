import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface ForceEpisodeModalProps {
  open: boolean;
  blockReason: string;
  onClose: () => void;
  onConfirmForce: (reason: string) => Promise<void>;
}

export const ForceEpisodeModal: React.FC<ForceEpisodeModalProps> = ({
  open,
  blockReason,
  onClose,
  onConfirmForce,
}) => {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError(null);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('强制开启下一集必须填写覆盖原因');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onConfirmForce(reason.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[105] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="门禁拦截二次确认"
    >
      <div
        className="animate-cinema-in w-full max-w-md rounded-xl border border-[#E5A93C]/40 bg-[#181920] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-2 text-[#F3C363]">
            <AlertTriangle className="h-4 w-4" />
            <h3 className="text-sm font-semibold">前集尚未完成回写门禁</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div className="rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/12 px-3.5 py-2.5 text-[13px] leading-relaxed text-[#F5D08A]">
            {blockReason || '当前上一集尚未完成 Step 6 三文件回写，默认阻止开启下一集。'}
          </div>
          <div>
            <label className="mb-1.5 block text-[13px] font-medium text-zinc-200">
              强制开启原因（将记入审计记录） *
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              placeholder="例如：提前构思下一集节拍，稍后补齐上集账本回写"
              className="w-full rounded-lg border border-white/15 bg-[#0D0E12] px-3 py-2.5 text-sm text-zinc-100 outline-none transition focus:border-[#E5A93C]/60"
              autoFocus
            />
          </div>
          {error && <p className="text-[13px] text-[#FCA5A5]">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/15 bg-white/[0.04] px-4 py-2 text-[13px] text-zinc-200 transition hover:bg-white/[0.1]"
            >
              返回完善
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#E5A93C] px-4 py-2 text-[13px] font-semibold text-[#09090B] transition hover:brightness-110 disabled:opacity-60"
            >
              {submitting ? '正在开启…' : '强制开启下一集'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
