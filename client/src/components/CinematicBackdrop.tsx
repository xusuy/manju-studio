import React, { useEffect, useRef, useState } from 'react';
import { cn } from '../utils/format';
import { usePrefersReducedMotion } from '../utils/motion';

interface CinematicBackdropProps {
  src?: string | null;
  opacity?: number;
  blurClass?: string;
  scaleClass?: string;
  debounceMs?: number;
  transitionMs?: number;
  className?: string;
  vignette?: 'hero' | 'platform' | 'none';
}

/**
 * Double-buffered cinematic background image switcher.
 * Only tracks current committed layer + incoming layer, preloading only the latest candidate
 * to avoid decoding dozens of full-resolution PNGs at once.
 */
export const CinematicBackdrop: React.FC<CinematicBackdropProps> = ({
  src,
  opacity = 0.3,
  blurClass = '',
  scaleClass = 'scale-[1.03]',
  debounceMs = 60,
  transitionMs = 500,
  className,
  vignette = 'hero',
}) => {
  const reducedMotion = usePrefersReducedMotion();
  const effectiveDuration = reducedMotion ? 0 : transitionMs;

  const [slots, setSlots] = useState<{ a: string | null; b: string | null; active: 'a' | 'b' }>({
    a: src ?? null,
    b: null,
    active: 'a',
  });

  const reqSeqRef = useRef(0);
  const currentShownRef = useRef<string | null>(src ?? null);

  useEffect(() => {
    const nextUrl = src ?? null;
    if (nextUrl === currentShownRef.current) {
      // Invalidate any in-flight loader callback for a previously hovered candidate
      reqSeqRef.current += 1;
      return;
    }

    const mySeq = ++reqSeqRef.current;
    let loader: HTMLImageElement | null = null;

    const timer = window.setTimeout(() => {
      if (mySeq !== reqSeqRef.current) return;

      if (!nextUrl) {
        currentShownRef.current = null;
        setSlots((prev) => {
          const target = prev.active === 'a' ? 'b' : 'a';
          return { ...prev, [target]: null, active: target };
        });
        return;
      }

      loader = new Image();
      loader.decoding = 'async';
      loader.onload = () => {
        if (mySeq !== reqSeqRef.current) return;
        currentShownRef.current = nextUrl;
        setSlots((prev) => {
          const target = prev.active === 'a' ? 'b' : 'a';
          return { ...prev, [target]: nextUrl, active: target };
        });
      };
      loader.onerror = () => {
        // Keep current visible layer on load error
      };
      loader.src = nextUrl;
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
      if (loader) {
        loader.onload = null;
        loader.onerror = null;
      }
    };
  }, [src, debounceMs]);

  const layerStyle = (isActive: boolean): React.CSSProperties => ({
    opacity: isActive ? opacity : 0,
    transitionProperty: 'opacity',
    transitionDuration: `${effectiveDuration}ms`,
    transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
  });

  return (
    <div className={cn('pointer-events-none absolute inset-0 overflow-hidden bg-[#060608]', className)}>
      <div className="hero-fallback-bg absolute inset-0" />

      {slots.a && (
        <img
          src={slots.a}
          alt=""
          aria-hidden="true"
          style={layerStyle(slots.active === 'a')}
          className={cn(
            'absolute inset-0 h-full w-full object-cover object-center will-change-[opacity]',
            blurClass,
            scaleClass
          )}
        />
      )}

      {slots.b && (
        <img
          src={slots.b}
          alt=""
          aria-hidden="true"
          style={layerStyle(slots.active === 'b')}
          className={cn(
            'absolute inset-0 h-full w-full object-cover object-center will-change-[opacity]',
            blurClass,
            scaleClass
          )}
        />
      )}

      {vignette === 'hero' && (
        <>
          <div className="hero-vignette-x absolute inset-0" />
          <div className="hero-vignette-y absolute inset-0" />
        </>
      )}

      {vignette === 'platform' && <div className="platform-radial-vignette absolute inset-0" />}
    </div>
  );
};
