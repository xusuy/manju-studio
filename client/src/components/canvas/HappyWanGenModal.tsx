import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Film,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import type { HappyWanEstimateResult } from '@manju/shared';
import { api } from '../../api/client';
import { cn } from '../../utils/format';

export interface HappyWanConfirmPayload {
  taskNo: string;
  resolution: '480p' | '720p' | '1080p';
  seed: number;
  confirmToken?: string;
  dryRun: boolean;
}

interface HappyWanGenModalProps {
  open: boolean;
  projectId: string;
  seasonId: string;
  episodeId: string;
  taskNo: string;
  initialResolution?: string;
  onClose: () => void;
  onConfirm: (payload: HappyWanConfirmPayload) => void;
}

function normalizeRes(raw?: string): '480p' | '720p' | '1080p' {
  const s = (raw ?? '').toLowerCase();
  if (s.includes('1080')) return '1080p';
  if (s.includes('480')) return '480p';
  return '720p';
}

export const HappyWanGenModal: React.FC<HappyWanGenModalProps> = ({
  open,
  projectId,
  seasonId,
  episodeId,
  taskNo,
  initialResolution,
  onClose,
  onConfirm,
}) => {
  const [resolution, setResolution] = useState<'480p' | '720p' | '1080p'>(() =>
    normalizeRes(initialResolution)
  );
  const [seedInput, setSeedInput] = useState<string>('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [dryRun, setDryRun] = useState(false);
  const [estimate, setEstimate] = useState<HappyWanEstimateResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setResolution(normalizeRes(initialResolution));
    setSeedInput('');
    setAdvancedOpen(false);
    setDryRun(false);
    setEstimate(null);
    setError(null);
  }, [open, taskNo, initialResolution]);

  const runEstimate = useCallback(
    async (res: '480p' | '720p' | '1080p', explicitSeed?: number, dryRunOnly?: boolean) => {
      if (!projectId || !seasonId || !episodeId || !taskNo) return;
      setLoading(true);
      setError(null);
      try {
        const result = await api.estimateHappyWan(projectId, seasonId, episodeId, {
          taskNo,
          resolution: res,
          seed: explicitSeed,
          dryRunOnly: dryRunOnly || undefined,
        });
        setEstimate(result);
        setSeedInput(String(result.seed));
      } catch (err) {
        setError(err instanceof Error ? err.message : '预估积分失败');
        setEstimate(null);
      } finally {
        setLoading(false);
      }
    },
    [projectId, seasonId, episodeId, taskNo]
  );

  useEffect(() => {
    if (!open) return;
    void runEstimate(resolution, undefined, dryRun);
  }, [open, resolution, dryRun, runEstimate]);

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

  const trimmedSeed = seedInput.trim();
  const parsedSeed = Number(trimmedSeed);
  const hasValidSeedInput = trimmedSeed !== '' && Number.isInteger(parsedSeed) && parsedSeed >= 0;
  const validSeed = hasValidSeedInput ? parsedSeed : estimate?.seed ?? 0;
  const seedModified = Boolean(estimate && hasValidSeedInput && validSeed !== estimate.seed);

  const canSubmitLive = Boolean(
    estimate &&
      estimate.scriptExists &&
      estimate.apiKeyConfigured &&
      estimate.ready &&
      estimate.confirmToken &&
      !seedModified &&
      !loading
  );
  const canSubmitDryRun = Boolean((estimate?.scriptExists ?? false) && !loading);
  const canSubmit = dryRun ? canSubmitDryRun : canSubmitLive;

  const handleConfirm = () => {
    if (!canSubmit || !estimate) return;
    onConfirm({
      taskNo,
      resolution,
      seed: validSeed,
      confirmToken: dryRun ? undefined : estimate.confirmToken,
      dryRun,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`AI 重新生成视频 · 任务${taskNo}`}
    >
      <div
        className="animate-cinema-in flex w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#12141b] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E2B354]/40 bg-[#E2B354]/12 text-[#EDD08A]">
              <Film className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                AI 重新生成视频 · 任务{taskNo}
              </h2>
              <p className="text-xs text-zinc-400">
                生成前自动检查素材与预估 HappyWan 积分消耗
              </p>
            </div>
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

        {/* Body */}
        <div className="space-y-4 p-5">
          {/* Resolution Switch */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-300">目标分辨率（切换即重新估价）</span>
              {estimate && (
                <span className="font-mono text-zinc-400">
                  {estimate.shotLabel} · {estimate.durationSec}s
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(['480p', '720p', '1080p'] as const).map((res) => (
                <button
                  key={res}
                  type="button"
                  disabled={loading}
                  onClick={() => setResolution(res)}
                  className={cn(
                    'rounded-xl border px-3 py-2.5 font-mono text-xs font-semibold transition',
                    resolution === res
                      ? 'border-[#E2B354] bg-[#E2B354]/16 text-[#EDD08A]'
                      : 'border-white/[0.1] bg-[#0b0c10] text-zinc-300 hover:border-white/[0.22]'
                  )}
                >
                  {res}
                </button>
              ))}
            </div>
          </div>

          {/* Collapsible Advanced Seed Option (Auto-random by default) */}
          <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b0c10]">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs text-zinc-300 transition hover:bg-white/[0.03] hover:text-zinc-100"
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" />
                高级选项（默认自动随机抽卡，一般无需调整）
              </span>
              {advancedOpen ? (
                <ChevronUp className="h-3.5 w-3.5 text-zinc-400" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
              )}
            </button>

            {advancedOpen && (
              <div className="space-y-2 border-t border-white/[0.08] p-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-300">随机种子（Seed，用于控制画面变化与复现）</span>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void runEstimate(resolution, hasValidSeedInput ? validSeed : undefined, dryRun)}
                    className="inline-flex items-center gap-1 text-xs text-[#7DD3FC] hover:underline disabled:opacity-50"
                  >
                    <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
                    按此种子重估
                  </button>
                </div>
                <input
                  type="number"
                  min={0}
                  value={seedInput}
                  onChange={(e) => setSeedInput(e.target.value)}
                  placeholder="默认自动分配随机种子"
                  className="w-full rounded-lg border border-white/[0.12] bg-[#12141b] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-[#E2B354]/60"
                />
                {seedModified && !dryRun && (
                  <div className="text-xs text-[#F5D08A]">
                    种子已修改，请点击「按此种子重估」后生成
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Estimate Result Card */}
          {loading ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-[#0b0c10] py-6 text-xs text-zinc-300">
              <Loader2 className="h-4 w-4 animate-spin text-[#E2B354]" />
              正在检查本地素材与预估积分…
            </div>
          ) : error ? (
            <div className="flex items-start gap-2 rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-3.5 text-xs text-[#FCA5A5]">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : estimate ? (
            <div className="space-y-3 rounded-xl border border-white/[0.1] bg-[#0b0c10] p-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-white/[0.08] bg-[#12141b] p-3">
                  <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                    <Coins className="h-3.5 w-3.5 text-[#E2B354]" />
                    预估积分
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[#EDD08A]">
                    {typeof estimate.estimatedCredits === 'number'
                      ? `${estimate.estimatedCredits}`
                      : '待定'}
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.08] bg-[#12141b] p-3">
                  <div className="text-xs text-zinc-400">请求体体积</div>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums text-zinc-100">
                    {typeof estimate.payloadSizeMb === 'number'
                      ? `${estimate.payloadSizeMb.toFixed(1)} MB`
                      : '—'}
                  </div>
                </div>
              </div>

              {/* Environment Checks */}
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center gap-2">
                  {estimate.scriptExists ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#34D399]" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 text-[#EF4444]" />
                  )}
                  <span className={estimate.scriptExists ? 'text-zinc-200' : 'text-[#FCA5A5]'}>
                    {estimate.scriptExists
                      ? 'HappyWan 生成脚本已就绪'
                      : '未检测到工具/HappyWan视频生成客户端.py（无法真机生成）'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {estimate.apiKeyConfigured ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#34D399]" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 text-[#E2B354]" />
                  )}
                  <span className={estimate.apiKeyConfigured ? 'text-zinc-200' : 'text-[#F5D08A]'}>
                    {estimate.apiKeyConfigured
                      ? 'METASO_API_KEY 已配置'
                      : '未检测到 METASO_API_KEY（仅可预检演练，禁止真机扣费）'}
                  </span>
                </div>
              </div>

              {estimate.missingAssets.length > 0 && (
                <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-2.5 text-xs text-[#FCA5A5]">
                  <div className="font-semibold">缺失以下参考素材：</div>
                  <div className="mt-1 font-mono leading-relaxed">
                    {estimate.missingAssets.join('、')}
                  </div>
                </div>
              )}

              {estimate.summary && (
                <div className="text-xs leading-relaxed text-zinc-400">{estimate.summary}</div>
              )}
            </div>
          ) : null}

          {/* Dry Run Toggle */}
          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={dryRun}
              onChange={(e) => setDryRun(e.target.checked)}
              className="h-4 w-4 rounded accent-[#E2B354]"
            />
            <span>仅预检演练（不调用远端接口、不扣除积分）</span>
          </label>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.12] bg-white/[0.04] px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={handleConfirm}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E2B354] px-4 py-2 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {dryRun ? '开始预检演练' : '确认生成视频'}
          </button>
        </div>
      </div>
    </div>
  );
};
