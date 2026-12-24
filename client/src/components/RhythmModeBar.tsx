import React from 'react';
import {
  RHYTHM_MODES,
  RHYTHM_MODE_CONFIG,
  SCRIPT_SPEC_LABELS,
  SCRIPT_SPEC_OPTIONS,
} from '@manju/shared';
import type { RhythmMode, ScriptSpec } from '@manju/shared';
import { cn } from '../utils/format';

interface RhythmModeBarProps {
  rhythmMode: RhythmMode;
  scriptSpec: ScriptSpec;
  saving?: boolean;
  onChangeMode: (nextMode: RhythmMode) => void;
  onChangeSpec: (nextSpec: ScriptSpec) => void;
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
                  'rounded-full px-3.5 py-1.5 text-[13px] font-medium transition duration-200 disabled:opacity-60',
                  active
                    ? 'bg-[#E2B354] text-[#060608] font-semibold'
                    : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                )}
              >
                {cfg.label}
              </button>
            );
          })}
        </div>

        {/* 65-70s / 90s / 120s Spec Switch */}
        <div className="inline-flex items-center gap-1 rounded-full border border-white/[0.07] bg-[#0D0E13] p-1">
          {SCRIPT_SPEC_OPTIONS.map((s) => {
            const active = scriptSpec === s;
            return (
              <button
                key={s}
                type="button"
                disabled={saving}
                onClick={() => onChangeSpec(s)}
                className={cn(
                  'rounded-full px-3 py-1 font-mono text-[13px] tabular-nums transition duration-200 disabled:opacity-60',
                  active
                    ? 'bg-white/[0.14] text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-100'
                )}
              >
                {SCRIPT_SPEC_LABELS[s]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] leading-relaxed text-zinc-300">
        <span>{activeConfig.summary}</span>
        {saving && (
          <span className="font-mono text-xs text-[#E2B354]">正在同步设置…</span>
        )}
      </div>
    </div>
  );
};
