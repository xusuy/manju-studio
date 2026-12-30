import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  RefreshCw,
  Save,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { TRUSTED_RUNNER_TYPES } from '@manju/shared';
import type { AgentProbeResult, AgentProfile, TrustedRunnerType } from '@manju/shared';
import { api } from '../api/client';
import { cn } from '../utils/format';

interface AgentConfigModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (profiles: AgentProfile[]) => void;
}

const PRIMARY_TASKS = [
  '卡秒剧本',
  '质检后剧本优化',
  '分镜拆解',
  '视频提示词',
  '账本回写',
  '剪映多轨预装',
  '补镜精修',
] as const;

const QA_TASKS = ['节拍规划', '独立新会话剧本质检'] as const;

const IMAGE_TASKS = ['角色定妆', '三视图', '核心道具', '场景母图', '失败切 APIMart'] as const;

export const AgentConfigModal: React.FC<AgentConfigModalProps> = ({
  open,
  onClose,
  onSaved,
}) => {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [probes, setProbes] = useState<Record<string, AgentProbeResult>>({});
  const [loading, setLoading] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const applyProbeList = (results: AgentProbeResult[]) => {
    const map: Record<string, AgentProbeResult> = {};
    for (const r of results) {
      map[r.profileId] = r;
      map[r.runnerType] = r;
    }
    setProbes(map);
  };

  const loadAndProbe = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const [list, probeResults] = await Promise.all([
        api.listAgentProfiles(),
        api.probeAgentProfiles().catch(() => [] as AgentProbeResult[]),
      ]);
      setProfiles(list);
      if (probeResults.length > 0) {
        applyProbeList(probeResults);
      }
    } catch (err) {
      setMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : '读取 AI 引擎状态失败',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setAdvancedOpen(false);
    void loadAndProbe();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, loadAndProbe]);

  const primaryProfile = useMemo(
    () =>
      profiles.find((p) => p.role === 'primary' && p.runnerType === 'dsh') ??
      profiles.find((p) => p.runnerType === 'dsh') ??
      profiles.find((p) => p.role === 'primary'),
    [profiles]
  );

  const qaProfile = useMemo(
    () =>
      profiles.find((p) => p.role === 'qa' && p.runnerType === 'agy') ??
      profiles.find((p) => p.role === 'qa') ??
      profiles.find((p) => p.runnerType === 'agy'),
    [profiles]
  );

  const imageProfile = useMemo(
    () =>
      profiles.find((p) => p.role === 'image_gen') ??
      profiles.find((p) => p.runnerType === 'codex' && p.role !== 'post_edit'),
    [profiles]
  );

  if (!open) return null;

  const getProbeFor = (profile?: AgentProfile, fallbackRunner?: TrustedRunnerType) => {
    if (profile && probes[profile.id]) return probes[profile.id];
    if (profile && probes[profile.runnerType]) return probes[profile.runnerType];
    if (fallbackRunner && probes[fallbackRunner]) return probes[fallbackRunner];
    return undefined;
  };

  const primaryProbe = getProbeFor(primaryProfile, 'dsh');
  const qaProbe = getProbeFor(qaProfile, 'agy');
  const imageProbe = getProbeFor(imageProfile, 'codex');

  const primaryReady = Boolean(
    primaryProbe ? primaryProbe.available : primaryProfile?.resolvedPath && primaryProfile.enabled
  );
  const qaReady = Boolean(
    qaProbe ? qaProbe.available : qaProfile?.resolvedPath && qaProfile.enabled
  );
  const imageReady = Boolean(
    imageProbe ? imageProbe.available : imageProfile?.resolvedPath && imageProfile.enabled
  );

  const primaryPath = primaryProbe?.resolvedPath ?? primaryProfile?.resolvedPath;
  const qaPath = qaProbe?.resolvedPath ?? qaProfile?.resolvedPath;
  const imagePath = imageProbe?.resolvedPath ?? imageProfile?.resolvedPath;

  const handleAutoConfigure = async () => {
    setDetecting(true);
    setMessage(null);
    try {
      const updated = await api.autoConfigureAi();
      setProfiles(updated);
      onSaved?.(updated);
      const probeResults = await api.probeAgentProfiles().catch(() => [] as AgentProbeResult[]);
      if (probeResults.length > 0) {
        applyProbeList(probeResults);
      }
      const readyCount = probeResults.filter((r) => r.available).length;
      setMessage({
        tone: 'ok',
        text:
          probeResults.length > 0
            ? `自动检测完成：已更新本机 AI 路由（${readyCount} 个引擎就绪）`
            : '自动检测完成：已刷新本机 AI 路由配置',
      });
    } catch (err) {
      setMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : '自动检测 AI 引擎失败',
      });
    } finally {
      setDetecting(false);
    }
  };

  const updateProfile = (idx: number, patch: Partial<AgentProfile>) => {
    setProfiles((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await api.saveAgentProfiles(profiles);
      setProfiles(saved);
      onSaved?.(saved);
      setMessage({ tone: 'ok', text: '已保存 AI 高级参数' });
    } catch (err) {
      setMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : '保存参数失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="AI 引擎 · 自动配置"
    >
      <div
        className="animate-cinema-in flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#12141B] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-6 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E2B354]/35 bg-[#E2B354]/15 text-[#EDD08A]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-semibold tracking-[0.02em] text-white">
                AI 引擎 · 自动配置
              </h2>
              <p className="mt-0.5 text-[13px] text-zinc-300">
                已自动检测并完成本机路由，无需手动配置
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleAutoConfigure()}
              disabled={detecting || loading}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/40 bg-[#E2B354]/15 px-4 py-2 text-[13px] font-medium text-[#EDD08A] transition hover:bg-[#E2B354]/20 disabled:opacity-60"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', detecting && 'animate-spin')} />
              {detecting ? '自动检测中…' : '重新自动检测'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6 scrollbar-thin">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-14 text-sm text-zinc-300">
              <div className="h-6 w-6 animate-spin rounded-full border border-white/15 border-t-[#E2B354]" />
              正在检测本机 AI 引擎…
            </div>
          ) : (
            <>
              {/* Three tactile auto-routing overview cards */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {/* Primary Engine Card */}
                <div className="card-tactile-gold flex flex-col rounded-2xl bg-gradient-to-b from-[#1B1813] via-[#13141A] to-[#0E0F14] p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E2B354]/40 bg-[#E2B354]/15 text-[#EDD08A]">
                        <Sparkles className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-medium text-[#EDD08A]">
                          主力执行引擎（剧本 / 优化 / 分镜 / 剪映等全流程）
                        </div>
                        <h3 className="mt-0.5 text-base font-semibold text-white">
                          DSH · WorkBuddy 池子
                        </h3>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium',
                        primaryReady
                          ? 'border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7]'
                          : 'border-[#E2B354]/40 bg-[#E2B354]/15 text-[#F5D08A]'
                      )}
                    >
                      <span
                        className={cn(
                          'h-2 w-2 rounded-full',
                          primaryReady ? 'bg-[#34D399]' : 'bg-[#E2B354]'
                        )}
                      />
                      {primaryReady ? '已自动就绪' : '未检测到本机主引擎'}
                      {primaryReady && primaryProbe?.version && (
                        <span className="font-mono text-zinc-200">· {primaryProbe.version}</span>
                      )}
                    </span>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {PRIMARY_TASKS.map((task) => (
                      <span
                        key={task}
                        className="rounded-full border border-[#E2B354]/25 bg-[#E2B354]/[0.08] px-2.5 py-1 text-xs text-[#F2D898]"
                      >
                        {task}
                      </span>
                    ))}
                  </div>

                  <div className="mt-auto pt-4">
                    <div className="rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2 font-mono text-xs text-zinc-300">
                      <span className="text-zinc-400">路径：</span>
                      <span className="break-all">
                        {primaryPath || (primaryReady ? '已通过 PATH 自动识别' : '未找到本机创作引擎可执行文件')}
                      </span>
                    </div>
                    {!primaryReady && primaryProbe?.error && (
                      <p className="mt-2 text-xs leading-relaxed text-[#FCA5A5]">
                        {primaryProbe.error}
                      </p>
                    )}
                  </div>
                </div>

                {/* Image Gen Engine Card */}
                <div className="card-tactile flex flex-col rounded-2xl bg-gradient-to-b from-[#131922] via-[#12141B] to-[#0E0F14] p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#38BDF8]/35 bg-[#38BDF8]/15 text-[#7DD3FC]">
                        <ImageIcon className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-medium text-[#7DD3FC]">
                          视觉生图引擎（出图专用 · 兜底 APIMart）
                        </div>
                        <h3 className="mt-0.5 text-base font-semibold text-white">
                          本机 Codex
                        </h3>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium',
                        imageReady
                          ? 'border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7]'
                          : 'border-[#E2B354]/40 bg-[#E2B354]/15 text-[#F5D08A]'
                      )}
                    >
                      <span
                        className={cn(
                          'h-2 w-2 rounded-full',
                          imageReady ? 'bg-[#34D399]' : 'bg-[#E2B354]'
                        )}
                      />
                      {imageReady ? '已自动就绪' : '未检测到本机生图引擎'}
                      {imageReady && imageProbe?.version && (
                        <span className="font-mono text-zinc-200">· {imageProbe.version}</span>
                      )}
                    </span>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {IMAGE_TASKS.map((task) => (
                      <span
                        key={task}
                        className="rounded-full border border-[#38BDF8]/25 bg-[#38BDF8]/[0.08] px-2.5 py-1 text-xs text-[#BAE6FD]"
                      >
                        {task}
                      </span>
                    ))}
                  </div>

                  <div className="mt-auto pt-4">
                    <div className="rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2 font-mono text-xs text-zinc-300">
                      <span className="text-zinc-400">路径：</span>
                      <span className="break-all">
                        {imagePath || (imageReady ? '已通过 PATH 自动识别' : '未找到本机生图引擎可执行文件')}
                      </span>
                    </div>
                    {!imageReady && imageProbe?.error && (
                      <p className="mt-2 text-xs leading-relaxed text-[#FCA5A5]">
                        {imageProbe.error}
                      </p>
                    )}
                  </div>
                </div>

                {/* Beat & QA Engine Card (Gemini) */}
                <div className="card-tactile flex flex-col rounded-2xl bg-gradient-to-b from-[#111E1D] via-[#12141B] to-[#0E0F14] p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/15 text-[#5EEAD4]">
                        <Scissors className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-medium text-[#5EEAD4]">
                          节拍与质检引擎（仅用于节拍规划 & 剧本质检）
                        </div>
                        <h3 className="mt-0.5 text-base font-semibold text-white">
                          Gemini Neon (High)
                        </h3>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium',
                        qaReady
                          ? 'border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7]'
                          : 'border-[#E2B354]/40 bg-[#E2B354]/15 text-[#F5D08A]'
                      )}
                    >
                      <span
                        className={cn(
                          'h-2 w-2 rounded-full',
                          qaReady ? 'bg-[#34D399]' : 'bg-[#E2B354]'
                        )}
                      />
                      {qaReady ? '已自动就绪' : '未检测到本机 Gemini (agy)'}
                      {qaReady && qaProbe?.version && (
                        <span className="font-mono text-zinc-200">· {qaProbe.version}</span>
                      )}
                    </span>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {QA_TASKS.map((task) => (
                      <span
                        key={task}
                        className="rounded-full border border-[#2DD4BF]/25 bg-[#2DD4BF]/[0.08] px-2.5 py-1 text-xs text-[#99F6E4]"
                      >
                        {task}
                      </span>
                    ))}
                  </div>

                  <div className="mt-auto pt-4">
                    <div className="rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2 font-mono text-xs text-zinc-300">
                      <span className="text-zinc-400">路径：</span>
                      <span className="break-all">
                        {qaPath || (qaReady ? '已通过 PATH 自动识别' : '未找到本机 agy 可执行文件')}
                      </span>
                    </div>
                    {!qaReady && qaProbe?.error && (
                      <p className="mt-2 text-xs leading-relaxed text-[#FCA5A5]">
                        {qaProbe.error}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Collapsed Advanced Parameters Accordion */}
              <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#0D0E13]">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-3.5 text-left transition hover:bg-white/[0.03]"
                >
                  <span className="inline-flex items-center gap-2 text-[13px] font-medium text-zinc-200">
                    <SlidersHorizontal className="h-4 w-4 text-zinc-400" />
                    高级参数查看（一般无需手动修改）
                  </span>
                  {advancedOpen ? (
                    <ChevronUp className="h-4 w-4 text-zinc-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-zinc-400" />
                  )}
                </button>

                {advancedOpen && (
                  <div className="space-y-3 border-t border-white/[0.08] p-4">
                    {profiles.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-white/15 py-8 text-center text-sm text-zinc-300">
                        暂无引擎参数记录，请点击右上角「重新自动检测」。
                      </div>
                    ) : (
                      <>
                        {profiles.map((profile, idx) => {
                          const probe = probes[profile.id] ?? probes[profile.runnerType];
                          return (
                            <div
                              key={profile.id}
                              className="rounded-lg border border-white/[0.08] bg-[#13151C] p-4"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5">
                                  <input
                                    type="checkbox"
                                    checked={profile.enabled}
                                    onChange={(e) =>
                                      updateProfile(idx, { enabled: e.target.checked })
                                    }
                                    className="h-4 w-4 accent-[#E2B354]"
                                  />
                                  <input
                                    type="text"
                                    value={profile.name}
                                    onChange={(e) => updateProfile(idx, { name: e.target.value })}
                                    className="rounded border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-medium text-zinc-100 outline-none focus:border-white/15 focus:bg-white/[0.03]"
                                  />
                                  <span className="rounded border border-white/15 bg-white/[0.06] px-2 py-0.5 font-mono text-xs text-zinc-300">
                                    {profile.id}
                                  </span>
                                  {profile.autoConfigured && (
                                    <span className="rounded-full border border-[#34D399]/30 bg-[#34D399]/10 px-2 py-0.5 text-xs text-[#6EE7B7]">
                                      自动配置
                                    </span>
                                  )}
                                </div>
                                {probe && (
                                  <span
                                    className={cn(
                                      'text-xs font-medium',
                                      probe.available ? 'text-[#6EE7B7]' : 'text-[#F5D08A]'
                                    )}
                                  >
                                    {probe.available ? '已检测到' : '未检测到'}
                                  </span>
                                )}
                              </div>

                              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-4">
                                <div>
                                  <label className="mb-1 block text-xs text-zinc-300">
                                    执行引擎
                                  </label>
                                  <select
                                    value={profile.runnerType}
                                    onChange={(e) =>
                                      updateProfile(idx, {
                                        runnerType: e.target.value as TrustedRunnerType,
                                      })
                                    }
                                    className="w-full rounded-md border border-white/15 bg-[#0D0E13] px-2.5 py-2 font-mono text-[13px] text-zinc-100 outline-none focus:border-[#E2B354]/55"
                                  >
                                    {TRUSTED_RUNNER_TYPES.map((rt) => (
                                      <option key={rt} value={rt}>
                                        {rt}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="mb-1 block text-xs text-zinc-300">
                                    Prompt 传入
                                  </label>
                                  <select
                                    value={profile.promptMode}
                                    onChange={(e) =>
                                      updateProfile(idx, {
                                        promptMode: e.target.value as 'stdin' | 'file' | 'arg',
                                      })
                                    }
                                    className="w-full rounded-md border border-white/15 bg-[#0D0E13] px-2.5 py-2 font-mono text-[13px] text-zinc-100 outline-none focus:border-[#E2B354]/55"
                                  >
                                    <option value="stdin">stdin</option>
                                    <option value="arg">arg</option>
                                    <option value="file">file</option>
                                  </select>
                                </div>
                                <div>
                                  <label className="mb-1 block text-xs text-zinc-300">
                                    超时 (秒)
                                  </label>
                                  <input
                                    type="number"
                                    min={10}
                                    max={3600}
                                    value={profile.timeoutSec}
                                    onChange={(e) =>
                                      updateProfile(idx, {
                                        timeoutSec: Number(e.target.value) || 300,
                                      })
                                    }
                                    className="w-full rounded-md border border-white/15 bg-[#0D0E13] px-2.5 py-2 font-mono text-[13px] tabular-nums text-zinc-100 outline-none focus:border-[#E2B354]/55"
                                  />
                                </div>
                                <div>
                                  <label className="mb-1 block text-xs text-zinc-300">
                                    参数模板
                                  </label>
                                  <input
                                    type="text"
                                    value={profile.argsTemplate.join(' ')}
                                    onChange={(e) =>
                                      updateProfile(idx, {
                                        argsTemplate: e.target.value
                                          .split(/\s+/)
                                          .filter(Boolean),
                                      })
                                    }
                                    className="w-full rounded-md border border-white/15 bg-[#0D0E13] px-2.5 py-2 font-mono text-[13px] text-zinc-100 outline-none focus:border-[#E2B354]/55"
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}

                        <div className="flex justify-end pt-1">
                          <button
                            type="button"
                            onClick={() => void handleSave()}
                            disabled={saving || loading}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[#E2B354] px-4 py-2 text-[13px] font-semibold text-[#060608] transition hover:brightness-110 disabled:opacity-60"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {saving ? '保存中…' : '保存高级参数'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] px-6 py-3.5">
          <div className="text-[13px]">
            {message ? (
              <span className={message.tone === 'ok' ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'}>
                {message.text}
              </span>
            ) : (
              <span className="text-zinc-300">
                常规创作默认路由至 AI 主创作引擎，生图任务自动切换至 AI 视觉生图引擎
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-white/15 bg-white/[0.05] px-4 py-1.5 text-[13px] font-medium text-zinc-200 transition hover:bg-white/[0.1] hover:text-white"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
