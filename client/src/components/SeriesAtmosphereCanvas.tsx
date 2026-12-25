import React, { useEffect, useRef } from 'react';
import { usePrefersReducedMotion } from '../utils/motion';

interface SeriesAtmosphereCanvasProps {
  /** Subtle warm gold or hover accent tint */
  accentHex?: string;
}

interface Ember {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  alpha: number;
  phase: number;
  speed: number;
  bokeh: boolean;
}

export const SeriesAtmosphereCanvas: React.FC<SeriesAtmosphereCanvasProps> = ({
  accentHex = '#E2B354',
}) => {
  const reducedMotion = usePrefersReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spotRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const count = width < 900 ? 22 : 36;
    const embers: Ember[] = Array.from({ length: count }, (_, i) => {
      const bokeh = i % 7 === 0;
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: bokeh ? 2.2 + Math.random() * 3.2 : 0.7 + Math.random() * 1.4,
        vx: (Math.random() - 0.5) * 0.14,
        vy: -(0.1 + Math.random() * 0.24),
        alpha: bokeh ? 0.1 + Math.random() * 0.16 : 0.18 + Math.random() * 0.42,
        phase: Math.random() * Math.PI * 2,
        speed: 0.008 + Math.random() * 0.014,
        bokeh,
      };
    });

    if (reducedMotion) {
      ctx.clearRect(0, 0, width, height);
      for (const e of embers) {
        ctx.beginPath();
        ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(226, 179, 84, ${e.alpha * 0.55})`;
        ctx.fill();
      }
      return () => window.removeEventListener('resize', resize);
    }

    let targetX = 0.5;
    let targetY = 0.25;
    let spotX = 0.5;
    let spotY = 0.25;

    const onPointerMove = (e: PointerEvent) => {
      if (!width || !height) return;
      targetX = e.clientX / width;
      targetY = e.clientY / height;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    let rafId = 0;
    const tick = () => {
      ctx.clearRect(0, 0, width, height);
      spotX += (targetX - spotX) * 0.06;
      spotY += (targetY - spotY) * 0.06;

      if (spotRef.current) {
        spotRef.current.style.setProperty('--spot-x', `${(spotX * 100).toFixed(2)}%`);
        spotRef.current.style.setProperty('--spot-y', `${(spotY * 100).toFixed(2)}%`);
      }

      for (const p of embers) {
        p.phase += p.speed;
        p.x += p.vx + Math.sin(p.phase) * 0.18;
        p.y += p.vy;

        if (p.y < -12) {
          p.y = height + 12;
          p.x = Math.random() * width;
        }
        if (p.x < -12) p.x = width + 12;
        if (p.x > width + 12) p.x = -12;

        const a = p.alpha * (0.65 + 0.35 * Math.sin(p.phase * 1.3));
        if (p.bokeh) {
          const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3.4);
          grad.addColorStop(0, `rgba(246, 223, 162, ${a})`);
          grad.addColorStop(0.55, `rgba(226, 179, 84, ${a * 0.28})`);
          grad.addColorStop(1, 'rgba(226, 179, 84, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * 3.4, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `rgba(242, 212, 142, ${a})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
    };
  }, [reducedMotion]);

  return (
    <div className="pointer-events-none fixed inset-0 z-[2] overflow-hidden" aria-hidden="true">
      {/* Soft top volumetric studio light halo */}
      <div
        className="absolute -top-36 left-1/2 h-[540px] w-[min(88vw,1120px)] -translate-x-1/2 rounded-full opacity-25 blur-[120px] transition-colors duration-700"
        style={{
          background: `radial-gradient(ellipse at center, ${accentHex} 0%, rgba(226,179,84,0.16) 46%, transparent 74%)`,
        }}
      />
      {/* Subtle damped pointer spotlight */}
      <div
        ref={spotRef}
        className="hub-cursor-spotlight absolute inset-0"
        style={{ '--spot-accent': `${accentHex}1A` } as React.CSSProperties}
      />
      {/* Subtle floating gilded cinema embers */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
};
