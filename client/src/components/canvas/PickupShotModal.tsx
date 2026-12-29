import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Coins,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  Scissors,
  Sparkles,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import type { HappyWanEstimateResult, VideoPickupItem } from '@manju/shared';
import { api } from '../../api/client';
import { useToast } from '../Toast';
import { cn, formatElapsedClock } from '../../utils/format';
import { formatCredits, getPickupVideoCredits } from '../../utils/credits';

export interface PickupShotRangeOption {
  shotNo: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  assetRefs?: string[];
  audioCue?: string;
  actionPrompt?: string;
}

export interface PickupParentAssetOption {
  slot: string;
  fileName: string;
  kind: 'image' | 'audio';
  url?: string;
}

export interface PickupShotModalProps {
  open: boolean;
  projectId: string;
  seasonId: string;
  episodeId: string;
  taskNo: string;
  parentVideoUrl: string;
  parentDurationSec: number;
  shotRanges: PickupShotRangeOption[];
  parentAssets?: PickupParentAssetOption[];
  initialShotNo?: string;
  initialShotNos?: string[];
  initialStartSec?: number;
  initialEndSec?: number;
  existingPickup?: VideoPickupItem | null;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}

function appendFrameQuery(videoUrl: string, sec: number): string {
  const safe = Math.max(0, Math.round(sec * 10) / 10);
  const sep = videoUrl.includes('?') ? '&' : '?';
  return `${videoUrl}${sep}poster=1&offset=${safe}`;
}

function fmtSec(v: number): string {
  return Number.isInteger(v) ? `${v}s` : `${v.toFixed(1)}s`;
}

export const PickupShotModal: React.FC<PickupShotModalProps> = ({
  open,
  projectId,
  seasonId,
  episodeId,
  taskNo,
  parentVideoUrl,
  parentDurationSec,
  shotRanges,
  parentAssets = [],
  initialShotNo,
  initialShotNos,
  initialStartSec,
  initialEndSec,
  existingPickup,
  onClose,
  onChanged,
}) => {
  const { pushToast } = useToast();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const defaultRange = useMemo(() => {
    if (existingPickup) {
      const shots =
        existingPickup.shotNos && existingPickup.shotNos.length > 0
          ? existingPickup.shotNos
          : existingPickup.shotNo
          ? existingPickup.shotNo.split('+').map((s) => s.trim()).filter(Boolean)
          : [];
      return {
        shotNos: shots,
        startSec: existingPickup.startSec,
        endSec: existingPickup.endSec,
      };
    }
    if (initialShotNos && initialShotNos.length > 0) {
      const matched = shotRanges.filter((s) => initialShotNos.includes(s.shotNo));
      if (matched.length > 0) {
        return {
          shotNos: matched.map((m) => m.shotNo),
          startSec: initialStartSec ?? matched[0].startSec,
          endSec: initialEndSec ?? matched[matched.length - 1].endSec,
        };
      }
    }
    if (initialStartSec !== undefined && initialEndSec !== undefined && initialEndSec > initialStartSec) {
      return {
        shotNos: initialShotNo ? [initialShotNo] : [],
        startSec: initialStartSec,
        endSec: initialEndSec,
      };
    }
    const matched = initialShotNo
      ? shotRanges.find((s) => s.shotNo === initialShotNo)
      : shotRanges[0];
    if (matched) {
      return {
        shotNos: [matched.shotNo],
        startSec: matched.startSec,
        endSec: matched.endSec,
      };
    }
    return {
      shotNos: [] as string[],
      startSec: 0,
      endSec: Math.min(parentDurationSec || 5, 4),
    };
  }, [existingPickup, initialShotNo, initialShotNos, initialStartSec, initialEndSec, shotRanges, parentDurationSec]);

  const [pickup, setPickup] = useState<VideoPickupItem | null>(existingPickup ?? null);
  const [selectedShots, setSelectedShots] = useState<string[]>(defaultRange.shotNos);
  const [startSec, setStartSec] = useState<number>(defaultRange.startSec);
  const [endSec, setEndSec] = useState<number>(defaultRange.endSec);
  const [durationSec, setDurationSec] = useState<number>(
    existingPickup?.durationSec ?? Math.max(2, Math.min(30, Math.ceil(defaultRange.endSec - defaultRange.startSec)))
  );
  const shotNoLabel = selectedShots.length > 0 ? selectedShots.join('+') : undefined;
  const [resolution, setResolution] = useState<'480p' | '720p' | '1080p'>(
    existingPickup?.resolution ?? '720p'
  );
  const [instruction, setInstruction] = useState<string>(existingPickup?.instruction ?? '');
  const [usePrevFrame, setUsePrevFrame] = useState<boolean>(existingPickup?.usePrevFrame ?? false);
  const [promptDraft, setPromptDraft] = useState<string>(existingPickup?.promptMarkdown ?? '');
  const [promptDirty, setPromptDirty] = useState(false);

  const availableImages = useMemo(
    () => parentAssets.filter((a) => a.kind === 'image'),
    [parentAssets]
  );
  const availableAudios = useMemo(
    () => parentAssets.filter((a) => a.kind === 'audio'),
    [parentAssets]
  );
  // Explicit user-selected asset fileNames (excluding _prev.png which has its own toggle).
  // `null` before first user toggle on a brand-new pickup lets backend auto-slim, unless user clicks any chip.
  const [selectedAssetNames, setSelectedAssetNames] = useState<string[] | null>(() =>
    existingPickup
      ? existingPickup.assets
          .filter((a) => !a.fileName.endsWith('_prev.png'))
          .map((a) => a.fileName)
      : null
  );
  const [assetsManuallyEdited, setAssetsManuallyEdited] = useState<boolean>(false);
  const [showExtraTaskAssets, setShowExtraTaskAssets] = useState<boolean>(false);

  const [buildingDraft, setBuildingDraft] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [estimate, setEstimate] = useState<HappyWanEstimateResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [togglingAdopt, setTogglingAdopt] = useState(false);
  const [genStartedAt, setGenStartedAt] = useState<number | null>(null);
  const [clockTick, setClockTick] = useState(() => Date.now());

  // Reset state cleanly when modal opens
  useEffect(() => {
    if (!open) return;
    setPickup(existingPickup ?? null);
    setSelectedShots(defaultRange.shotNos);
    setStartSec(defaultRange.startSec);
    setEndSec(defaultRange.endSec);
    setDurationSec(
      existingPickup?.durationSec ??
        Math.max(2, Math.min(30, Math.ceil(defaultRange.endSec - defaultRange.startSec)))
    );
    setResolution(existingPickup?.resolution ?? '720p');
    setInstruction(existingPickup?.instruction ?? '');
    setUsePrevFrame(existingPickup?.usePrevFrame ?? false);
    setPromptDraft(existingPickup?.promptMarkdown ?? '');
    setPromptDirty(false);
    setSelectedAssetNames(
      existingPickup
        ? existingPickup.assets
            .filter((a) => !a.fileName.endsWith('_prev.png'))
            .map((a) => a.fileName)
        : null
    );
    setAssetsManuallyEdited(false);
    setShowExtraTaskAssets(false);
    setEstimate(null);
    setGenStartedAt(existingPickup?.status === 'running' ? Date.parse(existingPickup.updatedAt) || Date.now() : null);
  }, [open, existingPickup, defaultRange]);

  // Seek parent video to startSec when ready
  useEffect(() => {
    if (!open) return;
    const v = videoRef.current;
    if (!v) return;
    const seek = () => {
      try {
        v.currentTime = Math.max(0, startSec);
      } catch {
        // ignore seek before metadata
      }
    };
    if (v.readyState >= 1) seek();
    else v.addEventListener('loadedmetadata', seek, { once: true });
  }, [open, startSec]);

  // Run estimate automatically when a draft is loaded or resolution changes
  useEffect(() => {
    if (!open || !pickup?.pickupId || pickup.status === 'running') return;
    let cancelled = false;
    setEstimating(true);
    api
      .estimatePickup(projectId, seasonId, episodeId, pickup.pickupId, { resolution })
      .then((res) => {
        if (!cancelled) setEstimate(res);
      })
      .catch(() => {
        if (!cancelled) setEstimate(null);
      })
      .finally(() => {
        if (!cancelled) setEstimating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, pickup?.pickupId, pickup?.updatedAt, pickup?.status, resolution, projectId, seasonId, episodeId]);

  // Poll status while pickup is generating in background
  useEffect(() => {
    if (!open || !pickup || pickup.status !== 'running') return;
    const tickTimer = window.setInterval(() => setClockTick(Date.now()), 1000);
    const pollTimer = window.setInterval(() => {
      void api
        .listPickups(projectId, seasonId, episodeId)
        .then((list) => {
          const hit = list.find((x) => x.pickupId === pickup.pickupId);
          if (!hit) return;
          setPickup(hit);
          if (hit.status !== 'running') {
            setGenStartedAt(null);
            void onChanged();
            if (hit.status === 'ready') {
              pushToast({
                tone: 'success',
                title: '局部补镜已生成完成',
                description: '已默认采纳并将在构建剪映草稿时自动挂入「01B_补镜覆轨」',
              });
            } else if (hit.status === 'failed') {
              pushToast({
                tone: 'error',
                title: '补镜生成未成功',
                description: hit.errorMessage || '请查看原因后重试',
              });
            }
          }
        })
        .catch(() => {});
    }, 3000);
    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
    };
  }, [open, pickup, projectId, seasonId, episodeId, onChanged, pushToast]);

  // Compute exact smart preset assets for the currently selected shot(s) (matching backend buildSlimPromptMarkdown)
  const shotPresetAssetNames = useMemo<string[]>(() => {
    const selectedShotObjs = selectedShots
      .map((sn) => shotRanges.find((s) => s.shotNo === sn))
      .filter((s): s is PickupShotRangeOption => Boolean(s));
    if (selectedShotObjs.length === 0) {
      return parentAssets.map((a) => a.fileName);
    }
    const refCodes = new Set(
      selectedShotObjs.flatMap((s) =>
        (s.assetRefs ?? []).filter((r) => !r.startsWith('道具UI_'))
      )
    );
    let presetImgs = availableImages;
    if (refCodes.size > 0) {
      const filteredImg = availableImages.filter((a) =>
        [...refCodes].some((code) => a.fileName.startsWith(`${code}_`))
      );
      if (filteredImg.length > 0) presetImgs = filteredImg;
    }

    const extractSpoken = (cue?: string) => {
      if (!cue) return [];
      const cleaned = cue
        .replace(/【(?:音效|BGM|配乐|背景音|画外音效)】[^。\n\r]*/g, ' ')
        .replace(/音效_[\u4e00-\u9fa5A-Za-z0-9_]+[^。\n\r]*/g, ' ');
      return [...cleaned.matchAll(/[「“]([^」”]+)[」”]/g)].map((m) => m[1].trim()).filter(Boolean);
    };
    const combinedCue = selectedShotObjs
      .map((s) => `${s.audioCue ?? ''} ${s.actionPrompt ?? ''}`)
      .join('\n');
    const isExplicitSilent = /无对白|全场沉默|闭口沉默|仅音效|纯动作/.test(combinedCue);
    const spokenQuotes = selectedShotObjs.flatMap((s) => extractSpoken(s.audioCue));
    const hasDialogue = !isExplicitSilent && spokenQuotes.length > 0;
    let presetAuds: PickupParentAssetOption[] = [];
    if (hasDialogue) {
      const filteredAud = availableAudios.filter((a) => {
        const charName = a.fileName.replace(/^音色_|\.\w+$/g, '');
        return combinedCue.includes(a.fileName) || (charName && combinedCue.includes(charName));
      });
      presetAuds = filteredAud.length > 0 ? filteredAud : availableAudios;
    }
    return [...presetImgs.map((a) => a.fileName), ...presetAuds.map((a) => a.fileName)];
  }, [selectedShots, shotRanges, parentAssets, availableImages, availableAudios]);

  const shotPresetSet = useMemo(() => new Set(shotPresetAssetNames), [shotPresetAssetNames]);

  const effectiveSelectedAssetNames = useMemo<string[]>(() => {
    if (selectedAssetNames !== null) return selectedAssetNames;
    if (pickup) {
      return pickup.assets
        .filter((a) => !a.fileName.endsWith('_prev.png'))
        .map((a) => a.fileName);
    }
    return shotPresetAssetNames;
  }, [selectedAssetNames, pickup, shotPresetAssetNames]);

  const effectiveSelectedSet = useMemo(
    () => new Set(effectiveSelectedAssetNames),
    [effectiveSelectedAssetNames]
  );

  // Primary pool: 本镜预设素材 + (if editing an older draft) any currently checked assets so user can uncheck them directly
  const primaryImages = useMemo(
    () =>
      availableImages.filter(
        (a) => shotPresetSet.has(a.fileName) || effectiveSelectedSet.has(a.fileName)
      ),
    [availableImages, shotPresetSet, effectiveSelectedSet]
  );
  const extraImages = useMemo(
    () =>
      availableImages.filter(
        (a) => !shotPresetSet.has(a.fileName) && !effectiveSelectedSet.has(a.fileName)
      ),
    [availableImages, shotPresetSet, effectiveSelectedSet]
  );
  const primaryAudios = useMemo(
    () =>
      availableAudios.filter(
        (a) => shotPresetSet.has(a.fileName) || effectiveSelectedSet.has(a.fileName)
      ),
    [availableAudios, shotPresetSet, effectiveSelectedSet]
  );
  const extraAudios = useMemo(
    () =>
      availableAudios.filter(
        (a) => !shotPresetSet.has(a.fileName) && !effectiveSelectedSet.has(a.fileName)
      ),
    [availableAudios, shotPresetSet, effectiveSelectedSet]
  );

  const isMatchingShotPreset = useMemo(() => {
    const cur = [...new Set(effectiveSelectedAssetNames)].sort().join('|');
    const pre = [...new Set(shotPresetAssetNames)].sort().join('|');
    return cur === pre;
  }, [effectiveSelectedAssetNames, shotPresetAssetNames]);

  const pickupBaseAssetNames = useMemo(
    () =>
      pickup
        ? pickup.assets
            .filter((a) => !a.fileName.endsWith('_prev.png'))
            .map((a) => a.fileName)
        : [],
    [pickup]
  );

  const assetsDirty = useMemo(() => {
    if (!pickup || !assetsManuallyEdited || selectedAssetNames === null) return false;
    const a = [...new Set(selectedAssetNames)].sort().join('|');
    const b = [...new Set(pickupBaseAssetNames)].sort().join('|');
    return a !== b;
  }, [pickup, assetsManuallyEdited, selectedAssetNames, pickupBaseAssetNames]);

  if (!open) return null;

  const maxSec = Math.max(parentDurationSec || 30, endSec);
  const clampedSpan = Math.max(0.4, Math.round((endSec - startSec) * 10) / 10);

  const nudgeStart = (delta: number) => {
    const next = Math.max(0, Math.min(endSec - 0.4, Math.round((startSec + delta) * 10) / 10));
    setStartSec(next);
    if (videoRef.current) videoRef.current.currentTime = next;
  };

  const nudgeEnd = (delta: number) => {
    const next = Math.max(startSec + 0.4, Math.min(maxSec, Math.round((endSec + delta) * 10) / 10));
    setEndSec(next);
    if (videoRef.current) videoRef.current.currentTime = next;
  };

  const setInFromPlayer = () => {
    const cur = Math.round((videoRef.current?.currentTime ?? startSec) * 10) / 10;
    const nextIn = Math.max(0, Math.min(maxSec - 0.5, cur));
    setStartSec(nextIn);
    if (endSec <= nextIn + 0.4) {
      setEndSec(Math.min(maxSec, Math.round((nextIn + 3) * 10) / 10));
    }
  };

  const setOutFromPlayer = () => {
    const cur = Math.round((videoRef.current?.currentTime ?? endSec) * 10) / 10;
    const nextOut = Math.max(startSec + 0.4, Math.min(maxSec, cur));
    setEndSec(nextOut);
    setDurationSec(Math.max(2, Math.min(30, Math.ceil(nextOut - startSec))));
  };

  const applyShotIndices = (indices: number[]) => {
    if (indices.length === 0) return;
    const sorted = [...new Set(indices)].sort((a, b) => a - b);
    const first = shotRanges[sorted[0]];
    const last = shotRanges[sorted[sorted.length - 1]];
    if (!first || !last) return;
    setSelectedShots(sorted.map((i) => shotRanges[i].shotNo));
    setStartSec(first.startSec);
    setEndSec(last.endSec);
    setDurationSec(Math.max(2, Math.min(30, Math.ceil(last.endSec - first.startSec))));
    if (videoRef.current) {
      videoRef.current.currentTime = first.startSec;
      void videoRef.current.play().catch(() => {});
    }
  };

  const handleToggleShot = (opt: PickupShotRangeOption) => {
    const clickedIdx = shotRanges.findIndex((s) => s.shotNo === opt.shotNo);
    if (clickedIdx < 0) return;
    const curIndices = selectedShots
      .map((sn) => shotRanges.findIndex((s) => s.shotNo === sn))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);

    if (curIndices.length === 0) {
      applyShotIndices([clickedIdx]);
      return;
    }
    if (curIndices.includes(clickedIdx)) {
      if (curIndices.length === 1) {
        applyShotIndices([clickedIdx]);
      } else if (clickedIdx === curIndices[0]) {
        applyShotIndices(curIndices.slice(1));
      } else if (clickedIdx === curIndices[curIndices.length - 1]) {
        applyShotIndices(curIndices.slice(0, -1));
      } else {
        applyShotIndices([clickedIdx]);
      }
      return;
    }
    const minI = Math.min(curIndices[0], clickedIdx);
    const maxI = Math.max(curIndices[curIndices.length - 1], clickedIdx);
    const contiguous: number[] = [];
    for (let i = minI; i <= maxI; i++) contiguous.push(i);
    applyShotIndices(contiguous);
  };

  const selectedIndices = selectedShots
    .map((sn) => shotRanges.findIndex((s) => s.shotNo === sn))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  const nextAdjacentIdx =
    selectedIndices.length > 0 && selectedIndices[selectedIndices.length - 1] + 1 < shotRanges.length
      ? selectedIndices[selectedIndices.length - 1] + 1
      : -1;

  const toggleAssetFileName = (fileName: string) => {
    const base = selectedAssetNames ?? effectiveSelectedAssetNames;
    const exists = base.includes(fileName);
    const next = exists ? base.filter((n) => n !== fileName) : [...base, fileName];
    setSelectedAssetNames(next);
    setAssetsManuallyEdited(true);
  };

  const applyImageSelection = (nextImages: string[]) => {
    const base = selectedAssetNames ?? effectiveSelectedAssetNames;
    const keptAudios = base.filter((name) => availableAudios.some((a) => a.fileName === name));
    setSelectedAssetNames([...nextImages, ...keptAudios]);
    setAssetsManuallyEdited(true);
  };

  const applyAudioSelection = (nextAudios: string[]) => {
    const base = selectedAssetNames ?? effectiveSelectedAssetNames;
    const keptImages = base.filter((name) => availableImages.some((a) => a.fileName === name));
    setSelectedAssetNames([...keptImages, ...nextAudios]);
    setAssetsManuallyEdited(true);
  };

  const applyShotPreset = () => {
    setSelectedAssetNames(shotPresetAssetNames);
    setAssetsManuallyEdited(true);
  };

  const ensureDraft = async (
    rebuildPrompt: boolean,
    explicitAssetsOverride?: string[]
  ): Promise<VideoPickupItem | null> => {
    setBuildingDraft(true);
    const explicitAssets =
      explicitAssetsOverride !== undefined
        ? explicitAssetsOverride
        : assetsManuallyEdited && selectedAssetNames !== null
        ? selectedAssetNames
        : undefined;
    try {
      let item: VideoPickupItem;
      if (!pickup) {
        item = await api.createPickupDraft(projectId, seasonId, episodeId, {
          taskNo,
          shotNo: shotNoLabel,
          shotNos: selectedShots.length > 0 ? selectedShots : undefined,
          startSec,
          endSec,
          durationSec,
          resolution,
          instruction: instruction.trim(),
          usePrevFrame,
          ...(explicitAssets !== undefined ? { selectedAssetFileNames: explicitAssets } : {}),
        });
      } else {
        item = await api.updatePickup(projectId, seasonId, episodeId, pickup.pickupId, {
          shotNo: shotNoLabel,
          shotNos: selectedShots.length > 0 ? selectedShots : undefined,
          startSec,
          endSec,
          durationSec,
          resolution,
          instruction: instruction.trim(),
          usePrevFrame,
          rebuildPrompt: rebuildPrompt || explicitAssets !== undefined,
          ...(explicitAssets !== undefined ? { selectedAssetFileNames: explicitAssets } : {}),
          ...(rebuildPrompt || explicitAssets !== undefined
            ? {}
            : promptDirty
            ? { promptMarkdown: promptDraft }
            : {}),
        });
      }
      setPickup(item);
      setPromptDraft(item.promptMarkdown);
      setPromptDirty(false);
      setSelectedAssetNames(
        item.assets.filter((a) => !a.fileName.endsWith('_prev.png')).map((a) => a.fileName)
      );
      setAssetsManuallyEdited(false);
      await onChanged();
      return item;
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '生成补镜草案失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
      return null;
    } finally {
      setBuildingDraft(false);
    }
  };

  const handleAiPolish = async () => {
    if (!instruction.trim()) {
      pushToast({ tone: 'warn', title: '请先填写需要修正的画面问题' });
      return;
    }
    const base =
      !pickup || assetsDirty || pickup.usePrevFrame !== usePrevFrame
        ? await ensureDraft(Boolean(pickup))
        : pickup;
    if (!base) return;
    setPolishing(true);
    try {
      const refined = await api.aiPolishPickup(
        projectId,
        seasonId,
        episodeId,
        base.pickupId,
        instruction.trim()
      );
      setPickup(refined);
      setPromptDraft(refined.promptMarkdown);
      setPromptDirty(false);
      pushToast({ tone: 'success', title: 'AI 已精修补镜提示词' });
      await onChanged();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'AI 精修失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setPolishing(false);
    }
  };

  const handleSavePromptManual = async () => {
    if (!pickup) return;
    setBuildingDraft(true);
    try {
      const updated = await api.updatePickup(projectId, seasonId, episodeId, pickup.pickupId, {
        durationSec,
        resolution,
        instruction: instruction.trim(),
        promptMarkdown: promptDraft,
      });
      setPickup(updated);
      setPromptDraft(updated.promptMarkdown);
      setPromptDirty(false);
      pushToast({ tone: 'success', title: '补镜提示词已保存' });
      await onChanged();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '保存失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setBuildingDraft(false);
    }
  };

  const handleGenerate = async () => {
    setSubmitting(true);
    try {
      let target = pickup;
      if (!target) {
        target = await ensureDraft(false);
      } else if (
        promptDirty ||
        assetsDirty ||
        target.shotNo !== shotNoLabel ||
        target.startSec !== startSec ||
        target.endSec !== endSec ||
        target.durationSec !== durationSec ||
        target.resolution !== resolution ||
        target.usePrevFrame !== usePrevFrame
      ) {
        const rangeOrAssetChanged =
          assetsDirty ||
          target.usePrevFrame !== usePrevFrame ||
          target.shotNo !== shotNoLabel ||
          target.startSec !== startSec ||
          target.endSec !== endSec;
        const explicitAssets =
          assetsManuallyEdited && selectedAssetNames !== null ? selectedAssetNames : undefined;
        target = await api.updatePickup(projectId, seasonId, episodeId, target.pickupId, {
          shotNo: shotNoLabel,
          shotNos: selectedShots.length > 0 ? selectedShots : undefined,
          startSec,
          endSec,
          durationSec,
          resolution,
          instruction: instruction.trim(),
          usePrevFrame,
          rebuildPrompt: rangeOrAssetChanged && !promptDirty,
          ...(explicitAssets !== undefined ? { selectedAssetFileNames: explicitAssets } : {}),
          ...(promptDirty && !assetsDirty ? { promptMarkdown: promptDraft } : {}),
        });
        setPickup(target);
        setPromptDraft(target.promptMarkdown);
        setPromptDirty(false);
        setSelectedAssetNames(
          target.assets.filter((a) => !a.fileName.endsWith('_prev.png')).map((a) => a.fileName)
        );
        setAssetsManuallyEdited(false);
      }
      if (!target) return;
      const started = await api.generatePickup(projectId, seasonId, episodeId, target.pickupId, {
        resolution,
        seed: estimate?.seed,
      });
      setPickup(started);
      setGenStartedAt(Date.now());
      pushToast({
        tone: 'info',
        title: `已提交局部补镜（${started.durationSec}s · ${started.resolution.toUpperCase()}）`,
        description: '仅重拍该区间，生成完成后自动挂载剪映「01B_补镜覆轨」',
      });
      await onChanged();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '提交补镜失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecover = async () => {
    if (!pickup) return;
    setRecovering(true);
    try {
      const res = await api.recoverPickup(projectId, seasonId, episodeId, pickup.pickupId);
      setPickup(res);
      await onChanged();
      pushToast({
        tone: res.status === 'ready' ? 'success' : 'info',
        title: res.status === 'ready' ? '已从云端无损拉回补镜成片' : '已刷新云端状态',
        description: res.errorMessage,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '续查云端失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setRecovering(false);
    }
  };

  const handleToggleAdopt = async () => {
    if (!pickup) return;
    setTogglingAdopt(true);
    try {
      const updated = await api.updatePickup(projectId, seasonId, episodeId, pickup.pickupId, {
        adopted: !pickup.adopted,
      });
      setPickup(updated);
      await onChanged();
      pushToast({
        tone: 'success',
        title: updated.adopted ? '已采纳进剪映 01B_补镜覆轨' : '已取消挂载（保留素材不删除）',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '切换状态失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setTogglingAdopt(false);
    }
  };

  const isRunning = pickup?.status === 'running';
  const elapsedLabel = genStartedAt ? formatElapsedClock(Math.max(0, clockTick - genStartedAt)) : '00:00';
  const slimImages = pickup?.assets.filter((a) => a.kind === 'image') ?? [];
  const slimAudios = pickup?.assets.filter((a) => a.kind === 'audio') ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#101219] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0b0d13] px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Scissors className="h-4 w-4 text-[#e2b354]" />
              <span className="text-sm font-semibold text-white">
                局部补镜 · 任务 {taskNo}
              </span>
              {shotNoLabel && (
                <span className="rounded border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 font-mono text-xs font-medium text-sky-200">
                  {shotNoLabel}
                  {selectedShots.length > 1 ? `（连续 ${selectedShots.length} 镜）` : ''}
                </span>
              )}
              <span className="rounded border border-teal-500/35 bg-teal-500/15 px-2 py-0.5 text-xs font-medium text-teal-200">
                直挂剪映 01B_补镜覆轨 · 主视频一刀不切
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              只重拍问题区间，自动瘦身素材节省积分；成片在剪映草稿中精准覆盖对应时间点并自动静音底轨。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.1] bg-white/[0.04] p-1.5 text-zinc-300 transition hover:bg-white/[0.1] hover:text-white"
            aria-label="关闭弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-12 scrollbar-thin">
          {/* Left Column: Parent Video + Shot/Time Trim + Before/After Frame Anchors */}
          <div className="space-y-3.5 lg:col-span-5">
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#0b0d13] p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-200">原片参照与入出点定位</span>
                <span className="font-mono text-zinc-400">
                  原片总长 {fmtSec(parentDurationSec)}
                </span>
              </div>

              <video
                ref={videoRef}
                controls
                src={parentVideoUrl}
                className="aspect-[16/9] w-full rounded-lg border border-white/[0.1] bg-black"
              />

              {/* Quick Contiguous Multi-Shot Selection */}
              {shotRanges.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-zinc-400">
                      按镜号锁定区间（点相邻镜可连续多选，再点首尾可取消）：
                    </span>
                    {nextAdjacentIdx >= 0 && (
                      <button
                        type="button"
                        onClick={() => handleToggleShot(shotRanges[nextAdjacentIdx])}
                        className="rounded-md border border-teal-400/45 bg-teal-500/15 px-2 py-0.5 font-mono text-xs font-medium text-teal-200 transition hover:bg-teal-500/25"
                      >
                        + 连选下一镜 {shotRanges[nextAdjacentIdx].shotNo}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {shotRanges.map((opt) => {
                      const active = selectedShots.includes(opt.shotNo);
                      return (
                        <button
                          key={opt.shotNo}
                          type="button"
                          onClick={() => handleToggleShot(opt)}
                          className={cn(
                            'rounded-lg border px-2 py-1 font-mono text-xs transition',
                            active
                              ? 'border-[#e2b354] bg-[#e2b354]/20 font-semibold text-[#f6dfa2]'
                              : 'border-white/[0.1] bg-white/[0.03] text-zinc-300 hover:border-white/25 hover:text-white'
                          )}
                        >
                          {opt.shotNo} · {fmtSec(opt.startSec)}-{fmtSec(opt.endSec)}
                        </button>
                      );
                    })}
                  </div>
                  {selectedShots.length > 1 && (
                    <div className="flex items-center justify-between rounded-lg border border-[#e2b354]/30 bg-[#e2b354]/10 px-2.5 py-1.5 text-xs text-[#f6dfa2]">
                      <span>
                        已连选 {selectedShots.length} 镜：{selectedShots.join(' + ')}（{startSec.toFixed(1)}s–{endSec.toFixed(1)}s）
                      </span>
                      <button
                        type="button"
                        onClick={() => applyShotIndices([selectedIndices[0]])}
                        className="shrink-0 underline hover:text-white"
                      >
                        仅留首镜
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Precision IN / OUT Controls */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-[#11131a] p-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-400">入点 IN</span>
                    <span className="font-mono font-semibold text-[#f6dfa2]">
                      {startSec.toFixed(1)}s
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => nudgeStart(-0.2)}
                      className="flex-1 rounded border border-white/[0.1] bg-white/[0.04] py-1 font-mono text-xs text-zinc-200 hover:bg-white/[0.1]"
                    >
                      -0.2s
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeStart(0.2)}
                      className="flex-1 rounded border border-white/[0.1] bg-white/[0.04] py-1 font-mono text-xs text-zinc-200 hover:bg-white/[0.1]"
                    >
                      +0.2s
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={setInFromPlayer}
                    className="w-full rounded border border-[#e2b354]/40 bg-[#e2b354]/10 py-1 text-xs font-medium text-[#f6dfa2] hover:bg-[#e2b354]/20"
                  >
                    设为当前播放时间
                  </button>
                </div>

                <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-[#11131a] p-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-400">出点 OUT</span>
                    <span className="font-mono font-semibold text-sky-200">
                      {endSec.toFixed(1)}s
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => nudgeEnd(-0.2)}
                      className="flex-1 rounded border border-white/[0.1] bg-white/[0.04] py-1 font-mono text-xs text-zinc-200 hover:bg-white/[0.1]"
                    >
                      -0.2s
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeEnd(0.2)}
                      className="flex-1 rounded border border-white/[0.1] bg-white/[0.04] py-1 font-mono text-xs text-zinc-200 hover:bg-white/[0.1]"
                    >
                      +0.2s
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={setOutFromPlayer}
                    className="w-full rounded border border-sky-400/40 bg-sky-500/10 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/20"
                  >
                    设为当前播放时间
                  </button>
                </div>
              </div>
            </div>

            {/* Live Before/After Seam Anchor Preview */}
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#0b0d13] p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-200">前后接缝参考帧预览</span>
                <span className="font-mono text-zinc-400">覆轨跨度 {clampedSpan.toFixed(1)}s</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="aspect-[16/9] overflow-hidden rounded-lg border border-white/[0.1] bg-black">
                    <img
                      src={appendFrameQuery(parentVideoUrl, Math.max(0, startSec - 0.08))}
                      alt="入点前接帧"
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="text-center font-mono text-xs text-zinc-400">
                    入点前接帧 · {Math.max(0, startSec - 0.08).toFixed(1)}s
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="aspect-[16/9] overflow-hidden rounded-lg border border-white/[0.1] bg-black">
                    <img
                      src={appendFrameQuery(parentVideoUrl, Math.min(maxSec, endSec + 0.08))}
                      alt="出点后接帧"
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="text-center font-mono text-xs text-zinc-400">
                    出点后接帧 · {Math.min(maxSec, endSec + 0.08).toFixed(1)}s
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Fix Instruction + Slimmed Prompt + Generation & Preview */}
          <div className="space-y-3.5 lg:col-span-7">
            {/* Fix Instruction & Options */}
            <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0b0d13] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-zinc-100">
                  本次局部补镜修正要求
                </label>
                <span className="text-xs text-zinc-400">清晰指出错误项与期望画面</span>
              </div>
              <textarea
                rows={3}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="例如：陈长生胸前绝对不能挂工牌，也不要抬手碰或看工牌；仅萧红妆佩戴工牌，陈长生只需侧身冷静开口说原台词。"
                className="w-full rounded-lg border border-white/[0.12] bg-[#11131a] px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:border-[#e2b354]/60 focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
                  <input
                    type="checkbox"
                    checked={usePrevFrame}
                    onChange={(e) => setUsePrevFrame(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-white/25 bg-[#11131a] accent-[#e2b354]"
                  />
                  <span>挂载入点前接帧作光影参考（切镜处默认不勾，避免锁死旧构图）</span>
                </label>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-400">生成时长</span>
                  <select
                    value={durationSec}
                    onChange={(e) => setDurationSec(Number(e.target.value))}
                    className="rounded-lg border border-white/[0.12] bg-[#11131a] px-2 py-1 font-mono text-xs text-zinc-100"
                  >
                    {[...new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 18, 20, 25, 30, durationSec])]
                      .sort((a, b) => a - b)
                      .map((s) => (
                        <option key={s} value={s}>
                          {s} 秒
                        </option>
                      ))}
                  </select>

                  <span className="text-xs text-zinc-400">分辨率</span>
                  <select
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value as '480p' | '720p' | '1080p')}
                    className="rounded-lg border border-white/[0.12] bg-[#11131a] px-2 py-1 font-mono text-xs text-zinc-100"
                  >
                    <option value="720p">720P（默认）</option>
                    <option value="480p">480P（极速试拍）</option>
                    <option value="1080p">1080P</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={buildingDraft || isRunning}
                  onClick={() => void ensureDraft(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#e2b354]/45 bg-[#e2b354]/15 px-3 py-1.5 text-xs font-medium text-[#f6dfa2] transition hover:bg-[#e2b354]/25 disabled:opacity-50"
                >
                  {buildingDraft ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {pickup ? '按当前设定重生成瘦身草案' : '① 生成瘦身补镜草案'}
                </button>

                <button
                  type="button"
                  disabled={polishing || buildingDraft || isRunning || !instruction.trim()}
                  onClick={() => void handleAiPolish()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-purple-400/40 bg-purple-500/15 px-3 py-1.5 text-xs font-medium text-purple-200 transition hover:bg-purple-500/25 disabled:opacity-50"
                >
                  {polishing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  {polishing ? 'AI 正在精修提示词…' : 'AI 精修补镜提示词（可选）'}
                </button>
              </div>
            </div>

            {/* Interactive Reference Images & Audio Picker (Loaded from Shot Preset First) */}
            {(availableImages.length > 0 || availableAudios.length > 0) && (
              <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0b0d13] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                    <Layers className="h-3.5 w-3.5 text-sky-300" />
                    <span>
                      本镜预设参考素材{shotNoLabel ? `（${shotNoLabel}）` : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-zinc-400">
                      已选 {availableImages.filter((a) => effectiveSelectedSet.has(a.fileName)).length} 图 ·{' '}
                      {availableAudios.filter((a) => effectiveSelectedSet.has(a.fileName)).length} 音
                    </span>
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={applyShotPreset}
                      title="重置为当前镜号预设所需的参考图与声音"
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition disabled:opacity-40',
                        isMatchingShotPreset
                          ? 'border-teal-400/55 bg-teal-500/20 text-teal-100'
                          : 'border-[#e2b354]/45 bg-[#e2b354]/15 text-[#f6dfa2] hover:bg-[#e2b354]/25'
                      )}
                    >
                      {isMatchingShotPreset && <Check className="h-3 w-3" />}
                      {isMatchingShotPreset ? '已用本镜预设' : '恢复本镜预设'}
                    </button>
                  </div>
                </div>

                {/* Preset Images */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-zinc-300">
                      本镜参考图（直接勾选或取消）
                    </span>
                    <div className="flex items-center gap-1.5">
                      {primaryImages.length > 0 && (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => applyImageSelection(primaryImages.map((a) => a.fileName))}
                          className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-300 hover:bg-white/[0.1] hover:text-white disabled:opacity-40"
                        >
                          全选本镜图
                        </button>
                      )}
                      {availableImages.some((a) => effectiveSelectedSet.has(a.fileName)) && (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => applyImageSelection([])}
                          className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-400 hover:bg-white/[0.1] hover:text-zinc-100 disabled:opacity-40"
                        >
                          清空图
                        </button>
                      )}
                    </div>
                  </div>
                  {primaryImages.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {primaryImages.map((img) => {
                        const checked = effectiveSelectedSet.has(img.fileName);
                        const isPreset = shotPresetSet.has(img.fileName);
                        return (
                          <button
                            key={img.fileName}
                            type="button"
                            disabled={isRunning}
                            onClick={() => toggleAssetFileName(img.fileName)}
                            title={img.fileName}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-left text-xs transition disabled:opacity-50',
                              checked
                                ? 'border-emerald-400/55 bg-emerald-500/15 text-emerald-100'
                                : 'border-white/[0.08] bg-white/[0.02] text-zinc-500 line-through hover:border-white/20 hover:text-zinc-300'
                            )}
                          >
                            <span
                              className={cn(
                                'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border',
                                checked
                                  ? 'border-emerald-400 bg-emerald-400 text-[#060608]'
                                  : 'border-zinc-600 bg-transparent'
                              )}
                            >
                              {checked && <Check className="h-2.5 w-2.5" />}
                            </span>
                            {img.url && (
                              <img
                                src={img.url}
                                alt={img.fileName}
                                className="h-5 w-7 shrink-0 rounded object-cover"
                              />
                            )}
                            <span className="max-w-[180px] truncate font-mono">
                              {img.fileName.replace(/\.[^.]+$/, '')}
                            </span>
                            {!isPreset && (
                              <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[10px] text-amber-200">
                                额外
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-[11px] text-zinc-500">本镜预设无参考图（可展开下方本任务其余素材补充）</div>
                  )}
                </div>

                {/* Preset Audios */}
                <div className="space-y-1.5 border-t border-white/[0.06] pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-zinc-300">
                      本镜参考声音（无对白镜头预设为 0 音）
                    </span>
                    <div className="flex items-center gap-1.5">
                      {primaryAudios.some((a) => effectiveSelectedSet.has(a.fileName)) && (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => applyAudioSelection([])}
                          className="rounded border border-purple-400/35 bg-purple-500/10 px-2 py-0.5 text-purple-200 hover:bg-purple-500/20 disabled:opacity-40"
                        >
                          清空声音
                        </button>
                      )}
                    </div>
                  </div>
                  {primaryAudios.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {primaryAudios.map((aud) => {
                        const checked = effectiveSelectedSet.has(aud.fileName);
                        const isPreset = shotPresetSet.has(aud.fileName);
                        return (
                          <button
                            key={aud.fileName}
                            type="button"
                            disabled={isRunning}
                            onClick={() => toggleAssetFileName(aud.fileName)}
                            title={aud.fileName}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition disabled:opacity-50',
                              checked
                                ? 'border-purple-400/55 bg-purple-500/20 text-purple-100'
                                : 'border-white/[0.08] bg-white/[0.02] text-zinc-500 line-through hover:border-white/20 hover:text-zinc-300'
                            )}
                          >
                            <span
                              className={cn(
                                'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border',
                                checked
                                  ? 'border-purple-300 bg-purple-300 text-[#060608]'
                                  : 'border-zinc-600 bg-transparent'
                              )}
                            >
                              {checked && <Check className="h-2.5 w-2.5" />}
                            </span>
                            <Volume2 className="h-3 w-3 shrink-0" />
                            <span className="font-mono">{aud.fileName}</span>
                            {!isPreset && (
                              <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[10px] text-amber-200">
                                非本镜预设
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-[11px] text-emerald-300/85">
                      本镜为无对白镜头，默认不挂载任何角色音色（避免人物强行开口）
                    </div>
                  )}
                </div>

                {/* Collapsible Extra Assets from Parent Task */}
                {(extraImages.length > 0 || extraAudios.length > 0) && (
                  <div className="border-t border-white/[0.06] pt-2">
                    <button
                      type="button"
                      onClick={() => setShowExtraTaskAssets((v) => !v)}
                      className="text-[11px] text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline"
                    >
                      {showExtraTaskAssets
                        ? '收起本任务其余素材'
                        : `+ 如需补充，展开本任务其余素材（还有 ${extraImages.length} 图 · ${extraAudios.length} 音）`}
                    </button>
                    {showExtraTaskAssets && (
                      <div className="mt-2 space-y-2 rounded-lg border border-white/[0.06] bg-[#07080d] p-2.5">
                        {extraImages.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {extraImages.map((img) => (
                              <button
                                key={img.fileName}
                                type="button"
                                disabled={isRunning}
                                onClick={() => toggleAssetFileName(img.fileName)}
                                title={`点击补充加入：${img.fileName}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.02] px-2 py-1 text-xs text-zinc-400 transition hover:border-emerald-400/45 hover:bg-emerald-500/10 hover:text-emerald-100 disabled:opacity-50"
                              >
                                <span className="font-mono text-emerald-300">+</span>
                                {img.url && (
                                  <img
                                    src={img.url}
                                    alt={img.fileName}
                                    className="h-4 w-6 shrink-0 rounded object-cover opacity-80"
                                  />
                                )}
                                <span className="max-w-[160px] truncate font-mono">
                                  {img.fileName.replace(/\.[^.]+$/, '')}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                        {extraAudios.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {extraAudios.map((aud) => (
                              <button
                                key={aud.fileName}
                                type="button"
                                disabled={isRunning}
                                onClick={() => toggleAssetFileName(aud.fileName)}
                                title={`点击补充加入：${aud.fileName}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.02] px-2 py-1 text-xs text-zinc-400 transition hover:border-purple-400/45 hover:bg-purple-500/10 hover:text-purple-100 disabled:opacity-50"
                              >
                                <span className="font-mono text-purple-300">+</span>
                                <Volume2 className="h-3 w-3 shrink-0" />
                                <span className="font-mono">{aud.fileName}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {assetsDirty && pickup && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
                    <span>参考素材勾选已变更，点击更新即可同步重写上传清单与绑定段落。</span>
                    <button
                      type="button"
                      disabled={buildingDraft || isRunning}
                      onClick={() => void ensureDraft(true, selectedAssetNames ?? [])}
                      className="rounded border border-amber-300/50 bg-amber-400/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-400/30 disabled:opacity-50"
                    >
                      应用素材变更并更新草案
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Slimmed Asset Summary + Editable Prompt */}
            {pickup && (
              <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0b0d13] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                    <Layers className="h-3.5 w-3.5 text-emerald-300" />
                    <span>
                      已自动瘦身素材：{slimImages.length} 图 + {slimAudios.length} 音
                    </span>
                    {pickup.parentAssetCount && (
                      <span className="font-normal text-zinc-400">
                        （原任务 {pickup.parentAssetCount.images} 图 + {pickup.parentAssetCount.audios} 音）
                      </span>
                    )}
                  </div>
                  {promptDirty && (
                    <button
                      type="button"
                      disabled={buildingDraft}
                      onClick={() => void handleSavePromptManual()}
                      className="rounded border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
                    >
                      保存提示词修改
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {pickup.assets.map((a) => (
                    <span
                      key={`${a.slot}-${a.fileName}`}
                      className={cn(
                        'inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-xs',
                        a.kind === 'audio'
                          ? 'border-purple-500/35 bg-purple-500/10 text-purple-200'
                          : a.fileName.endsWith('_prev.png')
                          ? 'border-[#e2b354]/40 bg-[#e2b354]/10 text-[#f6dfa2]'
                          : 'border-white/[0.1] bg-white/[0.04] text-zinc-300'
                      )}
                    >
                      {a.kind === 'audio' ? (
                        <Volume2 className="h-3 w-3" />
                      ) : (
                        <ImageIcon className="h-3 w-3" />
                      )}
                      <span>{a.slot}</span>
                      <span className="max-w-[180px] truncate opacity-85" title={a.fileName}>
                        {a.fileName.endsWith('_prev.png') ? '入点前接帧' : a.fileName}
                      </span>
                    </span>
                  ))}
                </div>

                <textarea
                  rows={8}
                  value={promptDraft}
                  onChange={(e) => {
                    setPromptDraft(e.target.value);
                    setPromptDirty(true);
                  }}
                  className="w-full rounded-lg border border-white/[0.1] bg-[#07080c] p-2.5 font-mono text-xs leading-relaxed text-zinc-200 focus:border-[#e2b354]/50 focus:outline-none scrollbar-thin"
                />
              </div>
            )}

            {/* Estimate & Generation Action */}
            <div className="space-y-3 rounded-xl border border-[#e2b354]/30 bg-gradient-to-b from-[#171510] to-[#0d0f15] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-[#f6dfa2]">
                  <Coins className="h-3.5 w-3.5 text-[#e2b354]" />
                  <span>补镜积分预估</span>
                </div>
                {estimating ? (
                  <span className="inline-flex items-center gap-1 text-zinc-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    正在核算积分与素材…
                  </span>
                ) : estimate ? (
                  <span
                    className={cn(
                      'font-mono font-semibold',
                      estimate.ready ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'
                    )}
                  >
                    {estimate.summary}
                  </span>
                ) : (
                  <span className="text-zinc-400">
                    仅重拍 {durationSec} 秒（原片 {fmtSec(parentDurationSec)}），大幅节省积分
                  </span>
                )}
              </div>

              {estimate && estimate.missingAssets.length > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>缺少素材：{estimate.missingAssets.join('、')}</span>
                </div>
              )}

              {/* Running Progress */}
              {isRunning && (
                <div className="space-y-2 rounded-lg border border-[#e2b354]/45 bg-[#e2b354]/10 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#f6dfa2]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e2b354]" />
                      云端正在生成局部补镜（{pickup.durationSec}s · {pickup.resolution.toUpperCase()}）…
                    </span>
                    <span className="font-mono text-[#edd08a]">{elapsedLabel}</span>
                  </div>
                  {pickup.remoteTaskId && (
                    <div className="font-mono text-xs text-zinc-300">
                      云端任务号：{pickup.remoteTaskId}（可关闭弹窗后台等待，不丢失）
                    </div>
                  )}
                </div>
              )}

              {/* Failed + Recoverable */}
              {pickup?.status === 'failed' && (
                <div className="space-y-2 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-200">
                  <div>{pickup.errorMessage || '上次补镜生成未成功'}</div>
                  {pickup.remoteTaskId && (
                    <button
                      type="button"
                      disabled={recovering}
                      onClick={() => void handleRecover()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#e2b354]/50 bg-[#e2b354]/20 px-3 py-1.5 text-xs font-medium text-[#f6dfa2] hover:bg-[#e2b354]/30 disabled:opacity-50"
                    >
                      {recovering ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      续查云端拉片（不重复扣费）
                    </button>
                  )}
                </div>
              )}

              {/* Ready Preview & Adopt Toggle */}
              {pickup?.status === 'ready' && pickup.videoUrl && (
                <div className="space-y-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/[0.08] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#6EE7B7]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      补镜成片已就绪（实测 {(pickup.actualDurationSec ?? pickup.durationSec).toFixed(1)}s）
                    </span>
                    <div className="flex items-center gap-2">
                      {(() => {
                        const pkCredits = getPickupVideoCredits(pickup);
                        if (pkCredits === undefined) return null;
                        return (
                          <span className="inline-flex items-center gap-1 rounded border border-[#e2b354]/45 bg-[#e2b354]/15 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#f6dfa2]">
                            <Coins className="h-3 w-3 text-[#e2b354]" />
                            消耗 {formatCredits(pkCredits)} 积分
                          </span>
                        );
                      })()}
                      <span className="font-mono text-zinc-300">
                        覆轨位置 {pickup.startSec.toFixed(1)}s 起
                      </span>
                    </div>
                  </div>
                  <video
                    key={pickup.videoUrl}
                    controls
                    src={pickup.videoUrl}
                    poster={pickup.videoPosterUrl}
                    className="aspect-[16/9] w-full rounded-lg border border-white/[0.12] bg-black"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={togglingAdopt}
                      onClick={() => void handleToggleAdopt()}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition',
                        pickup.adopted
                          ? 'border-[#34D399]/60 bg-[#34D399]/20 text-[#6EE7B7]'
                          : 'border-white/[0.15] bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'
                      )}
                    >
                      <Check className="h-3.5 w-3.5" />
                      {pickup.adopted ? '已采纳 · 自动挂入剪映 01B_补镜覆轨' : '暂未挂载 · 点击采纳进剪映覆轨'}
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-lg bg-[#34D399] px-3.5 py-1.5 text-xs font-semibold text-[#060608] hover:brightness-110"
                    >
                      完成并返回
                    </button>
                  </div>
                </div>
              )}

              {/* Primary Generate CTA */}
              {!isRunning && (
                <button
                  type="button"
                  disabled={submitting || buildingDraft || polishing}
                  onClick={() => void handleGenerate()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] shadow-[0_8px_22px_-8px_rgba(226,179,84,0.75)] transition hover:brightness-110 disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  {pickup?.status === 'ready'
                    ? `不满意 · 重新生成补镜（${durationSec}s · ${resolution.toUpperCase()}）`
                    : `生成局部补镜（${durationSec}s · ${resolution.toUpperCase()}）并挂入剪映 01B`}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
