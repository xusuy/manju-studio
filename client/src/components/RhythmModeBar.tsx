import React from 'react';
import { RHYTHM_MODES, RHYTHM_MODE_CONFIG } from '@manju/shared';
import type { RhythmMode } from '@manju/shared';
import { cn } from '../utils/format';

interface RhythmModeBarProps {
  rhythmMode: RhythmMode;
  scriptSpec: 90 | 120;
  saving?: boolean;
  onChangeMode: (nextMode: RhythmMode) => void;
  onChangeSpec: (nextSpec: 90 | 120) => void;
}

export const RhythmModeBar: React.FC<RhythmModeBarProps> = ({
  rhythmMode,
  scriptSpec,
  saving = false,
  onChangeMode,
  onChangeSpec,
}) => {
  const activeConfig = RHYTHM_MODE_CONFIG[rhythmMode];

  return (
    <div className="space-y-2 border-b border-white/[0.07] pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* 3 Rhythm Mode Segmented Pills */}
        <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-white/[0.07] bg-[#0D0E13] p-1">
          {RHYTHM_MODES.map((modeId) => {
            const cfg = RHYTHM_MODE_CONFIG[modeId];
            const active = rhythmMode === modeId;
            return (
              <button
                key={modeId}
                type="button"
                disabled={saving}
                onClick={() => onChangeMode(modeId)}
                className={cn(
                  'rounded-full px-3.5 py-1.5 text-xs font-medium transition duration-200 disabled:opacity-60',
                  active
                    ? 'bg-[#E2B354] text-[#060608] font-semibold'
                    : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100'
                )}
              >
                {cfg.label}
              </button>
            );
          })}
        </div>

        {/* 90s / 120s Spec Switch */}
        <div className="inline-flex items-center gap-1 rounded-full border border-white/[0.07] bg-[#0D0E13] p-1">
          {([90, 120] as const).map((s) => {
            const active = scriptSpec === s;
            return (
              <button
                key={s}
                type="button"
                disabled={saving}
                onClick={() => onChangeSpec(s)}
                className={cn(
                  'rounded-full px-3 py-1 font-mono text-[11px] tabular-nums transition duration-200 disabled:opacity-60',
                  active
                    ? 'bg-white/[0.12] text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-200'
                )}
              >
                {s}s
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] leading-relaxed text-zinc-500">
        <span>{activeConfig.summary}</span>
        {saving && (
          <span className="font-mono text-[10.5px] text-[#E2B354]">正在同步设置…</span>
        )}
      </div>
    </div>
  );
};
