import React, { useCallback, useEffect, useRef } from 'react';
import { cn } from '../utils/format';
import { usePrefersReducedMotion } from '../utils/motion';

interface TactileCardProps {
  children: React.ReactNode;
  className?: string;
  innerClassName?: string;
  variant?: 'default' | 'gold';
  maxTiltDeg?: number;
  liftPx?: number;
  enableTilt?: boolean;
  enableSheen?: boolean;
  preserve3d?: boolean;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onMouseEnter?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onMouseLeave?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  role?: string;
  tabIndex?: number;
  ariaLabel?: string;
}

/**
 * Lightweight, zero-dependency 3D tactile card.
 * Updates CSS custom properties (--mx, --my, --sheen-opacity) and damped 3D transform
 * directly on the DOM node to avoid React re-renders during pointer tracking.
 */
export const TactileCard: React.FC<TactileCardProps> = ({
  children,
  className,
  innerClassName,
  variant = 'default',
  maxTiltDeg = 5,
  liftPx = 6,
  enableTilt = true,
  enableSheen = true,
  preserve3d = false,
  onClick,
  onMouseEnter,
  onMouseLeave,
  onKeyDown,
  role,
  tabIndex,
  ariaLabel,
}) => {
  const reducedMotion = usePrefersReducedMotion();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const hoveringRef = useRef(false);
  const currentRef = useRef({ rx: 0, ry: 0, ty: 0 });
  const targetRef = useRef({ rx: 0, ry: 0, ty: 0 });

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startLoop = useCallback(() => {
    if (rafRef.current !== null) return;
    const step = () => {
      const el = cardRef.current;
      if (!el) {
        rafRef.current = null;
        return;
      }
      const cur = currentRef.current;
      const tgt = targetRef.current;
      cur.rx += (tgt.rx - cur.rx) * 0.14;
      cur.ry += (tgt.ry - cur.ry) * 0.14;
      cur.ty += (tgt.ty - cur.ty) * 0.16;

      el.style.transform = `perspective(1000px) translate3d(0, ${cur.ty.toFixed(2)}px, 0) rotateX(${cur.rx.toFixed(3)}deg) rotateY(${cur.ry.toFixed(3)}deg)`;

      const settled =
        Math.abs(tgt.rx - cur.rx) < 0.02 &&
        Math.abs(tgt.ry - cur.ry) < 0.02 &&
        Math.abs(tgt.ty - cur.ty) < 0.04;

      if (settled && !hoveringRef.current) {
        el.style.transform = '';
        rafRef.current = null;
        return;
      }

      rafRef.current = window.requestAnimationFrame(step);
    };
    rafRef.current = window.requestAnimationFrame(step);
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      stopLoop();
      if (cardRef.current) {
        cardRef.current.style.transform = '';
        cardRef.current.style.setProperty('--sheen-opacity', '0');
      }
    }
    return () => stopLoop();
  }, [reducedMotion, stopLoop]);

  const handlePointerEnter = (e: React.MouseEvent<HTMLDivElement>) => {
    hoveringRef.current = true;
    onMouseEnter?.(e);
    if (reducedMotion) return;
    if (enableSheen && cardRef.current) {
      cardRef.current.style.setProperty('--sheen-opacity', '1');
    }
    if (enableTilt) {
      targetRef.current.ty = -liftPx;
      startLoop();
    }
  };

  const handlePointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (reducedMotion || (!enableTilt && !enableSheen)) return;
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (enableSheen) {
      el.style.setProperty('--mx', `${px.toFixed(1)}px`);
      el.style.setProperty('--my', `${py.toFixed(1)}px`);
    }

    if (enableTilt) {
      const nx = px / rect.width - 0.5;
      const ny = py / rect.height - 0.5;
      targetRef.current = {
        rx: -ny * maxTiltDeg * 2,
        ry: nx * maxTiltDeg * 2,
        ty: -liftPx,
      };
      startLoop();
    }
  };

  const handlePointerLeave = (e: React.MouseEvent<HTMLDivElement>) => {
    hoveringRef.current = false;
    onMouseLeave?.(e);
    if (reducedMotion) return;
    if (enableSheen && cardRef.current) {
      cardRef.current.style.setProperty('--sheen-opacity', '0');
    }
    if (enableTilt) {
      targetRef.current = { rx: 0, ry: 0, ty: 0 };
      startLoop();
    }
  };

  return (
    <div
      ref={cardRef}
      role={role}
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onMouseEnter={handlePointerEnter}
      onMouseMove={handlePointerMove}
      onMouseLeave={handlePointerLeave}
      style={preserve3d ? { transformStyle: 'preserve-3d' } : undefined}
      className={cn(
        variant === 'gold' ? 'card-tactile-gold' : 'card-tactile',
        !reducedMotion && enableTilt && 'will-change-transform',
        className
      )}
    >
      {/* Inner surface: avoid overflow-hidden when preserve3d is active so translateZ layers do not flatten */}
      <div
        className={cn(
          'relative h-full w-full rounded-[inherit]',
          preserve3d ? 'overflow-visible' : 'overflow-hidden',
          innerClassName
        )}
        style={preserve3d ? { transformStyle: 'preserve-3d' } : undefined}
      >
        {children}
      </div>

      {/* Specular cursor sheen & brushed edge glint */}
      {enableSheen && !reducedMotion && (
        <>
          <div className="tactile-sheen" aria-hidden="true" />
          <div className="tactile-edge-glint" aria-hidden="true" />
        </>
      )}
    </div>
  );
};
