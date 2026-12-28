import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Coins,
  Film,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { MediaVersionItem, MediaVersionManifest, MediaVersionSource } from '@manju/shared';
import { api } from '../../api/client';
import { cn, formatBytes, formatTimeAgo } from '../../utils/format';
import { formatCredits, getVersionVideoCredits } from '../../utils/credits';
import type { LightboxMedia } from '../MediaLightbox';
import { useToast } from '../Toast';

interface MediaVersionManagerProps {
  projectId: string;
  mediaKind: 'image' | 'video';
  title: string;
  relPath?: string;
  seasonId?: string;
  episodeId?: string;
  taskNo?: string;
  defaultResolution?: '480p' | '720p' | '1080p';
  refreshKey?: number;
  isGenerating?: boolean;
  generationHeadline?: string;
  generateDisabledReason?: string;
  onChanged?: (manifest: MediaVersionManifest) => void;
  onOpenLightbox?: (media: LightboxMedia) => void;
  onStartCodexRegen?: (promptNote: string) => void;
  onOpenHappyWanModal?: () => void;
}

function sourceLabel(source: MediaVersionSource): { label: string; className: string } {
  switch (source) {
    case 'codex':
      return {
        label: 'AI 重绘',
        className: 'border-[#38BDF8]/35 bg-[#38BDF8]/15 text-[#7DD3FC]',
      };
    case 'happywan':
      return {
        label: 'HappyWan',
        className: 'border-[#E2B354]/35 bg-[#E2B354]/15 text-[#EDD08A]',
      };
    case 'upload':
      return {
        label: '本地导入',
        className: 'border-[#A855F7]/35 bg-[#A855F7]/15 text-purple-300',
      };
    case 'original':
    default:
      return {
        label: '原始底片',
        className: 'border-white/15 bg-white/[0.06] text-zinc-300',
      };
  }
}

export const MediaVersionManager: React.FC<MediaVersionManagerProps> = ({
  projectId,
  mediaKind,
  title,
  relPath,
  seasonId,
  episodeId,
  taskNo,
  defaultResolution = '720p',
  refreshKey = 0,
  isGenerating = false,
  generationHeadline,
  generateDisabledReason,
  onChanged,
  onOpenLightbox,
  onStartCodexRegen,
  onOpenHappyWanModal,
}) => {
  const { pushToast } = useToast();
  const [manifest, setManifest] = useState<MediaVersionManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [regenPrompt, setRegenPrompt] = useState('');
  const [uploadResolution, setUploadResolution] = useState<'720p' | '1080p' | '480p'>(defaultResolution);
  const [uploadNote, setUploadNote] = useState('');
  const [showUploadForm, setShowUploadForm] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadVersions = useCallback(async () => {
    if (!projectId) return;
    if (!relPath && !(seasonId && episodeId && taskNo)) return;
    setLoading(true);
    try {
      const data = await api.getMediaVersions(projectId, {
        relPath,
        seasonId,
        episodeId,
        taskNo,
      });
      setManifest(data);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '读取版本历史失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setLoading(false);
      setInitialized(true);
    }
  }, [projectId, relPath, seasonId, episodeId, taskNo, pushToast]);

  useEffect(() => {
    setInitialized(false);
    setManifest(null);
    void loadVersions();
  }, [loadVersions, refreshKey]);

  const handleActivate = async (version: MediaVersionItem) => {
    if (version.isActive || busyId) return;
    setBusyId(version.versionId);
    try {
      const updated = await api.activateMediaVersion(projectId, {
        relPath,
        seasonId,
        episodeId,
        taskNo,
        versionId: version.versionId,
      });
      setManifest(updated);
      pushToast({
        tone: 'success',
        title: `已切换至 v${version.versionNo}`,
      });
      onChanged?.(updated);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '切换版本失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (version: MediaVersionItem) => {
    if (version.isActive || busyId) return;
    const ok = window.confirm(`确定删除历史版本 v${version.versionNo}（${version.fileName}）？此操作不可恢复。`);
    if (!ok) return;
    setBusyId(version.versionId);
    try {
      const updated = await api.deleteMediaVersion(projectId, {
        relPath,
        seasonId,
        episodeId,
        taskNo,
        versionId: version.versionId,
      });
      setManifest(updated);
      pushToast({
        tone: 'success',
        title: `已删除旧版本 v${version.versionNo}`,
      });
      onChanged?.(updated);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '删除版本失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploading(true);
    try {
      const isVideoTask = Boolean(mediaKind === 'video' && seasonId && episodeId && taskNo);
      const updated = await api.uploadMediaVersion(
        projectId,
        {
          relPath: isVideoTask ? undefined : relPath,
          seasonId,
          episodeId,
          taskNo,
          fileName: mediaKind === 'video' ? undefined : file.name,
          resolution: mediaKind === 'video' ? uploadResolution : undefined,
          note: uploadNote.trim() || undefined,
        },
        file
      );
      setManifest(updated);
      setUploadNote('');
      setShowUploadForm(false);
      pushToast({
        tone: 'success',
        title: `已上传并切换为新版本`,
        description: file.name,
      });
      onChanged?.(updated);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '上传新版本失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setUploading(false);
    }
  };

  const versions = manifest?.versions ?? [];
  const totalVideoCredits =
    mediaKind === 'video'
      ? Math.round(
          versions.reduce((sum, v) => sum + (getVersionVideoCredits(v) ?? 0), 0) * 100
        ) / 100
      : 0;
  const accept = mediaKind === 'video' ? 'video/mp4,.mp4' : 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';

  return (
    <div className="space-y-3.5 rounded-xl border border-white/[0.1] bg-[#11131a] p-3.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-zinc-100">{title}</span>
            <span className="shrink-0 rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono text-xs tabular-nums text-zinc-300">
              {!initialized && loading ? '加载中…' : `${versions.length} 版`}
            </span>
            {mediaKind === 'video' && totalVideoCredits > 0 && (
              <span
                title="该任务所有已归档视频版本的 HappyWan 积分累计消耗"
                className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[#E2B354]/35 bg-[#E2B354]/12 px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums text-[#EDD08A]"
              >
                <Coins className="h-3 w-3 text-[#E2B354]" />
                {versions.length > 1 ? '累计 ' : ''}
                {formatCredits(totalVideoCredits)} 积分
              </span>
            )}
          </div>
          {relPath && (
            <div className="mt-0.5 truncate font-mono text-xs text-zinc-400">{relPath}</div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void loadVersions()}
          disabled={loading}
          className="rounded-lg border border-white/[0.12] bg-white/[0.04] p-1.5 text-zinc-300 transition hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
          title="刷新版本列表"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </button>
      </div>

      {/* Live Generation Indicator */}
      {isGenerating && (
        <div className="flex items-center gap-2 rounded-lg border border-[#E2B354]/40 bg-[#E2B354]/10 px-3 py-2 text-xs text-[#EDD08A]">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span className="truncate">{generationHeadline || 'AI 正在生成新版本…'}</span>
        </div>
      )}

      {/* Action Bar: Regen + Upload */}
      <div className="space-y-2.5 border-b border-white/[0.08] pb-3">
        {mediaKind === 'image' && onStartCodexRegen && (
          <div className="space-y-2">
            <textarea
              value={regenPrompt}
              onChange={(e) => setRegenPrompt(e.target.value)}
              rows={2}
              placeholder="输入补充提示词（可选），如：调整光影为冷青夜色、表情更克制…"
              className="w-full resize-none rounded-lg border border-white/[0.12] bg-[#0b0c10] px-3 py-2 text-xs leading-relaxed text-zinc-100 outline-none focus:border-[#E2B354]/60"
            />
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => {
                onStartCodexRegen(regenPrompt.trim());
                setRegenPrompt('');
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#E2B354] px-3 py-2 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {isGenerating
                ? 'AI 正在生图中…'
                : !initialized && loading
                ? '正在读取版本…'
                : versions.length > 0
                ? 'AI 重新生图'
                : 'AI 生成图片'}
            </button>
          </div>
        )}

        {mediaKind === 'video' && onOpenHappyWanModal && (
          <div className="space-y-1.5">
            <button
              type="button"
              disabled={isGenerating || Boolean(generateDisabledReason)}
              title={generateDisabledReason}
              onClick={onOpenHappyWanModal}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#E2B354] px-3 py-2 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isGenerating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : generateDisabledReason ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {isGenerating
                ? 'AI 视频生成中…'
                : generateDisabledReason
                ? '当前不可生成视频'
                : !initialized && loading
                ? '正在读取版本…'
                : versions.length > 0
                ? 'AI 重新生成视频（HappyWan）'
                : 'AI 生成视频（HappyWan）'}
            </button>
            {!isGenerating && generateDisabledReason && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs leading-relaxed text-amber-200">
                {generateDisabledReason}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={uploading}
            onClick={() => {
              if (mediaKind === 'video') {
                setShowUploadForm((v) => !v);
              } else {
                fileInputRef.current?.click();
              }
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/[0.14] bg-white/[0.04] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09] disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {uploading
              ? '上传入库中…'
              : mediaKind === 'video'
              ? '上传 / 导入本地 MP4 新版本'
              : '上传新图片版本'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept={accept}
            onChange={(e) => void handleFileSelected(e)}
            className="hidden"
          />
        </div>

        {mediaKind === 'video' && showUploadForm && (
          <div className="space-y-2 rounded-lg border border-white/[0.1] bg-[#0b0c10] p-3">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs text-zinc-400">分辨率:</span>
              {(['720p', '1080p', '480p'] as const).map((res) => (
                <button
                  key={res}
                  type="button"
                  onClick={() => setUploadResolution(res)}
                  className={cn(
                    'rounded border px-2 py-0.5 font-mono text-xs transition',
                    uploadResolution === res
                      ? 'border-[#E2B354]/60 bg-[#E2B354]/15 text-[#EDD08A]'
                      : 'border-white/10 bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  {res}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={uploadNote}
              onChange={(e) => setUploadNote(e.target.value)}
              placeholder="版本备注（可选），如：外部剪辑修口型版"
              className="w-full rounded-lg border border-white/[0.12] bg-[#11131a] px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-[#E2B354]/60"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="w-full rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/15 py-1.5 text-xs font-medium text-[#7DD3FC] transition hover:bg-[#38BDF8]/25 disabled:opacity-50"
            >
              选择本地 MP4 文件并上传
            </button>
          </div>
        )}
      </div>

      {/* Versions List */}
      {(!initialized || loading) && versions.length === 0 ? (
        <div className="space-y-2 py-2">
          <div className="h-16 animate-pulse rounded-lg border border-white/[0.06] bg-white/[0.04]" />
          <div className="h-16 animate-pulse rounded-lg border border-white/[0.06] bg-white/[0.03]" />
        </div>
      ) : versions.length === 0 ? (
        <div className="py-5 text-center text-xs text-zinc-400">
          暂无历史版本记录，生成或上传后将自动归档。
        </div>
      ) : (
        <div className="max-h-[320px] space-y-2 overflow-y-auto pr-0.5 scrollbar-thin">
          {[...versions].reverse().map((ver) => {
            const src = sourceLabel(ver.source);
            const busy = busyId === ver.versionId;
            return (
              <div
                key={ver.versionId}
                className={cn(
                  'rounded-lg border p-2.5 transition',
                  ver.isActive
                    ? 'border-[#E2B354]/55 bg-[#E2B354]/[0.06]'
                    : 'border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.18]'
                )}
              >
                <div className="flex gap-2.5">
                  {/* Thumbnail */}
                  <button
                    type="button"
                    onClick={() =>
                      onOpenLightbox?.({
                        kind: mediaKind,
                        url: ver.url,
                        title: `${title} · v${ver.versionNo}`,
                        subtitle: `${src.label} · ${ver.fileName}`,
                        relPath: ver.relPath,
                      })
                    }
                    className="h-14 w-20 shrink-0 overflow-hidden rounded-md border border-white/[0.1] bg-black/50"
                  >
                    {mediaKind === 'image' ? (
                      <img
                        src={ver.url}
                        alt={`v${ver.versionNo}`}
                        className="h-full w-full object-cover"
                      />
                    ) : ver.posterUrl ? (
                      <img
                        src={ver.posterUrl}
                        alt={`v${ver.versionNo}`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-zinc-500">
                        <Film className="h-4 w-4" />
                      </div>
                    )}
                  </button>

                  {/* Info */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-bold text-zinc-100">
                        v{ver.versionNo}
                      </span>
                      <span className={cn('rounded border px-1.5 py-0.5 text-xs', src.className)}>
                        {src.label}
                      </span>
                      {ver.isActive && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-[#34D399]/35 bg-[#34D399]/15 px-1.5 py-0.5 text-xs font-medium text-[#6EE7B7]">
                          <CheckCircle2 className="h-3 w-3" />
                          生效中
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-xs text-zinc-400">
                      {ver.resolution && <span>{ver.resolution}</span>}
                      {typeof ver.durationSec === 'number' && <span>{ver.durationSec.toFixed(1)}s</span>}
                      {mediaKind === 'video' && (() => {
                        const verCredits = getVersionVideoCredits(ver);
                        if (verCredits === undefined) return null;
                        return (
                          <span
                            title="本版本消耗的 HappyWan 积分"
                            className="inline-flex items-center gap-0.5 font-semibold tabular-nums text-[#EDD08A]"
                          >
                            <Coins className="h-3 w-3 text-[#E2B354]" />
                            {formatCredits(verCredits)} 积分
                          </span>
                        );
                      })()}
                      <span>{formatBytes(ver.size)}</span>
                      {ver.createdAt && <span>{formatTimeAgo(ver.createdAt)}</span>}
                    </div>

                    {ver.note && (
                      <div className="truncate text-xs text-zinc-300" title={ver.note}>
                        备注：{ver.note}
                      </div>
                    )}

                    {/* Actions */}
                    {!ver.isActive && (
                      <div className="flex items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleActivate(ver)}
                          className="rounded border border-[#38BDF8]/35 bg-[#38BDF8]/15 px-2 py-0.5 text-xs font-medium text-[#7DD3FC] transition hover:bg-[#38BDF8]/25 disabled:opacity-50"
                        >
                          {busy ? '处理中…' : '设为生效'}
                        </button>
                        {versions.length > 1 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDelete(ver)}
                            className="inline-flex items-center gap-1 rounded border border-[#EF4444]/30 bg-[#EF4444]/10 px-2 py-0.5 text-xs text-[#FCA5A5] transition hover:bg-[#EF4444]/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            删除
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
