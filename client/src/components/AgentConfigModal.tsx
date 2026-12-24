import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cpu, Radar, Save, X, XCircle } from 'lucide-react';
import { TRUSTED_RUNNER_TYPES } from '@manju/shared';
import type { AgentProbeResult, AgentProfile, TrustedRunnerType } from '@manju/shared';
import { api } from '../api/client';
import { cn } from '../utils/format';

interface AgentConfigModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (profiles: AgentProfile[]) => void;
}

export const AgentConfigModal: React.FC<AgentConfigModalProps> = ({
  open,
  onClose,
  onSaved,
}) => {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [probes, setProbes] = useState<Record<string, AgentProbeResult>>({});
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    setLoading(true);
    api
      .listAgentProfiles()
      .then((list) => setProfiles(list))
      .catch((err) =>
        setMessage({
          tone: 'err',
          text: err instanceof Error ? err.message : '读取 Agent 配置失败',
        })
      )
      .finally(() => setLoading(false));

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

  const handleProbe = async () => {
    setProbing(true);
    setMessage(null);
    try {
      const results = await api.probeAgentProfiles();
      const map: Record<string, AgentProbeResult> = {};
      for (const r of results) {
        map[r.profileId] = r;
        map[r.runnerType] = r;
      }
      setProbes(map);
      const okCount = results.filter((r) => r.available).length;
      setMessage({
        tone: 'ok',
        text: `探测完成：${okCount} / ${results.length} 个本机 CLI 可用`,
      });
    } catch (err) {
      setMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : '探测本机 CLI 失败',
      });
    } finally {
      setProbing(false);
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
      setMessage({ tone: 'ok', text: '已保存本机 Agent 配置' });
    } catch (err) {
      setMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : '保存配置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="本机 Agent 配置"
    >
      <div
        className="animate-cinema-in flex max-h-[86vh] w-full max-w-3xl flex-col rounded-xl border border-white/[0.1] bg-[#181920] shadow-cinema-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#38BDF8]/15 text-[#38BDF8]">
              <Cpu className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">本机 Agent CLI 配置</h2>
              <p className="text-[13px] text-zinc-300">
                仅允许受信任的 Runner 类型（codex / claude / agy / python / node）
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleProbe}
              disabled={probing}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#38BDF8]/40 bg-[#38BDF8]/14 px-3.5 py-2 text-[13px] font-medium text-[#7DD3FC] transition hover:bg-[#38BDF8]/22 disabled:opacity-60"
            >
              <Radar className={cn('h-4 w-4', probing && 'animate-spin')} />
              {probing ? '探测中…' : '探测本机 CLI'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="py-12 text-center text-sm text-zinc-400">正在加载配置…</div>
          ) : profiles.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/15 py-10 text-center text-sm text-zinc-400">
              后端未返回 Agent Profile，请检查 `/api/agents/profiles`。
            </div>
          ) : (
            <div className="space-y-3">
              {profiles.map((profile, idx) => {
                const probe = probes[profile.id] ?? probes[profile.runnerType];
                return (
                  <div
                    key={profile.id}
                    className="rounded-lg border border-white/[0.08] bg-[#0D0E12] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={profile.enabled}
                          onChange={(e) => updateProfile(idx, { enabled: e.target.checked })}
                          className="h-3.5 w-3.5 accent-[#E5A93C]"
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
                      </div>

                      {probe ? (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs',
                            probe.available
                              ? 'border-[#22C55E]/35 bg-[#22C55E]/12 text-[#4ADE80]'
                              : 'border-[#EF4444]/35 bg-[#EF4444]/12 text-[#FCA5A5]'
                          )}
                        >
                          {probe.available ? (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5" />
                          )}
                          {probe.available
                            ? `可用${probe.version ? ` · ${probe.version}` : ''}`
                            : '未检测到'}
                        </span>
                      ) : (
                        <span className="text-xs text-zinc-400">未探测</span>
                      )}
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-xs text-zinc-300">Runner</label>
                        <select
                          value={profile.runnerType}
                          onChange={(e) =>
                            updateProfile(idx, {
                              runnerType: e.target.value as TrustedRunnerType,
                            })
                          }
                          className="w-full rounded border border-white/15 bg-[#181920] px-2.5 py-2 font-mono text-[13px] text-zinc-100 outline-none focus:border-[#E5A93C]/55"
                        >
                          {TRUSTED_RUNNER_TYPES.map((rt) => (
                            <option key={rt} value={rt}>
                              {rt}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-zinc-300">Prompt 传入</label>
                        <select
                          value={profile.promptMode}
                          onChange={(e) =>
                            updateProfile(idx, {
                              promptMode: e.target.value as 'stdin' | 'file',
                            })
                          }
                          className="w-full rounded border border-white/15 bg-[#181920] px-2.5 py-2 font-mono text-[13px] text-zinc-100 outline-none focus:border-[#E5A93C]/55"
                        >
                          <option value="stdin">stdin</option>
                          <option value="file">file</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-zinc-300">超时 (秒)</label>
                        <input
                          type="number"
                          min={10}
                          max={3600}
                          value={profile.timeoutSec}
                          onChange={(e) =>
                            updateProfile(idx, { timeoutSec: Number(e.target.value) || 300 })
                          }
                          className="w-full rounded border border-white/15 bg-[#181920] px-2.5 py-2 font-mono text-[13px] tabular-nums text-zinc-100 outline-none focus:border-[#E5A93C]/55"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-zinc-300">参数模板</label>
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
                          className="w-full rounded border border-white/15 bg-[#181920] px-2.5 py-2 font-mono text-[13px] text-zinc-100 outline-none focus:border-[#E5A93C]/55"
                        />
                      </div>
                    </div>

                    {(probe?.resolvedPath || profile.resolvedPath) && (
                      <p className="mt-2 truncate font-mono text-xs text-zinc-400">
                        路径：{probe?.resolvedPath ?? profile.resolvedPath}
                      </p>
                    )}
                    {probe?.error && !probe.available && (
                      <p className="mt-1 font-mono text-xs text-[#FCA5A5]">{probe.error}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] px-5 py-3.5">
          <div className="text-xs">
            {message && (
              <span className={message.tone === 'ok' ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'}>
                {message.text}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-1.5 text-xs text-zinc-300 transition hover:bg-white/[0.08]"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#09090B] transition hover:brightness-110 disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? '保存中…' : '保存配置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
