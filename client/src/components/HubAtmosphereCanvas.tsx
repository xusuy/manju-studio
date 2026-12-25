import React, { useEffect, useRef } from 'react';
import { usePrefersReducedMotion } from '../utils/motion';

interface HubAtmosphereCanvasProps {
  /** Hex accent hue that shifts smoothly with hovered/focused orbital card */
  accentHex?: string;
  /** Normalized cursor position [-0.5, 0.5] for subtle parallax & particle wake */
  cursorRef: React.MutableRefObject<{ x: number; y: number; vx: number; vy: number; active: boolean }>;
}

interface Particle {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  alpha: number;
  phase: number;
  speed: number;
  bokeh: boolean;
  tintMix: number; // 0 = warm gold, 1 = active accent
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [226, 179, 84];
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const HubAtmosphereCanvas: React.FC<HubAtmosphereCanvasProps> = ({
  accentHex = '#E2B354',
  cursorRef,
}) => {
  const reducedMotion = usePrefersReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spotRef = useRef<HTMLDivElement | null>(null);
  const ringsRef = useRef<HTMLDivElement | null>(null);

  const targetRgbRef = useRef<[number, number, number]>(hexToRgb(accentHex));
  const currentRgbRef = useRef<[number, number, number]>(hexToRgb(accentHex));

  useEffect(() => {
    targetRgbRef.current = hexToRgb(accentHex);
  }, [accentHex]);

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

    const count = width < 900 ? 36 : 58;
    const particles: Particle[] = Array.from({ length: count }, (_, i) => {
      const bokeh = i % 6 === 0;
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: bokeh ? 2.4 + Math.random() * 3.8 : 0.7 + Math.random() * 1.65,
        vx: (Math.random() - 0.5) * 0.16,
        vy: -(0.12 + Math.random() * 0.32),
        alpha: bokeh ? 0.12 + Math.random() * 0.22 : 0.22 + Math.random() * 0.55,
        phase: Math.random() * Math.PI * 2,
        speed: 0.008 + Math.random() * 0.016,
        bokeh,
        tintMix: i % 3 === 0 ? 0.85 : 0.25,
      };
    });

    if (reducedMotion) {
      ctx.clearRect(0, 0, width, height);
      const [ar, ag, ab] = targetRgbRef.current;
      for (const p of particles) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${ar}, ${ag}, ${ab}, ${p.alpha * 0.6})`;
        ctx.fill();
      }
      return () => window.removeEventListener('resize', resize);
    }

    let rafId = 0;
    let spotX = 0.5;
    let spotY = 0.45;

    const frame = () => {
      ctx.clearRect(0, 0, width, height);

      // Smoothly interpolate accent RGB
      const cur = currentRgbRef.current;
      const tgt = targetRgbRef.current;
      cur[0] += (tgt[0] - cur[0]) * 0.04;
      cur[1] += (tgt[1] - cur[1]) * 0.04;
      cur[2] += (tgt[2] - cur[2]) * 0.04;

      // Damped cursor spotlight & parallax ring shift
      const cState = cursorRef.current;
      const desiredX = cState.active ? cState.x + 0.5 : 0.5;
      const desiredY = cState.active ? cState.y + 0.5 : 0.46;
      spotX += (desiredX - spotX) * 0.07;
      spotY += (desiredY - spotY) * 0.07;

      if (spotRef.current) {
        spotRef.current.style.setProperty('--spot-x', `${(spotX * 100).toFixed(2)}%`);
        spotRef.current.style.setProperty('--spot-y', `${(spotY * 100).toFixed(2)}%`);
      }
      if (ringsRef.current) {
        const px = (spotX - 0.5) * -28;
        const py = (spotY - 0.5) * -18;
        ringsRef.current.style.transform = `translate3d(${px.toFixed(2)}px, ${py.toFixed(2)}px, 0)`;
      }

      const pointerPxX = spotX * width;
      const pointerPxY = spotY * height;

      for (const p of particles) {
        p.phase += p.speed;
        p.x += p.vx + Math.sin(p.phase) * 0.22;
        p.y += p.vy;

        // Gentle magnetic repulsion around cursor
        if (cState.active) {
          const dx = p.x - pointerPxX;
          const dy = p.y - pointerPxY;
          const distSq = dx * dx + dy * dy;
          if (distSq > 1 && distSq < 26000) {
            const dist = Math.sqrt(distSq);
            const force = (1 - dist / 162) * 0.55;
            p.x += (dx / dist) * force;
            p.y += (dy / dist) * force;
          }
        }

        // Wrap around viewport
        if (p.y < -12) {
          p.y = height + 12;
          p.x = Math.random() * width;
        }
        if (p.x < -12) p.x = width + 12;
        if (p.x > width + 12) p.x = -12;

        const pulse = 0.65 + 0.35 * Math.sin(p.phase * 1.4);
        const r = Math.round(226 * (1 - p.tintMix) + cur[0] * p.tintMix);
        const g = Math.round(179 * (1 - p.tintMix) + cur[1] * p.tintMix);
        const b = Math.round(84 * (1 - p.tintMix) + cur[2] * p.tintMix);
        const a = p.alpha * pulse;

        if (p.bokeh) {
          const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3.4);
          grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${a})`);
          grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${a * 0.3})`);
          grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * 3.4, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [reducedMotion, cursorRef]);

  return (
    <div className="pointer-events-none fixed inset-0 z-[2] overflow-hidden" aria-hidden="true">
      {/* Dynamic volumetric top light well reacting to hovered/focused genre accent */}
      <div
        className="absolute inset-x-0 -top-44 mx-auto h-[520px] w-[980px] rounded-full opacity-35 blur-[130px] transition-colors duration-700"
        style={{
          background: `radial-gradient(ellipse at center, ${accentHex} 0%, rgba(226,179,84,0.18) 42%, transparent 72%)`,
        }}
      />

      {/* Soft feathered volumetric projector light beam starting above top edge (zero hard polygon edge) */}
      <div
        className="absolute -top-28 left-1/2 h-[72vh] w-[min(74vw,860px)] -translate-x-1/2 opacity-30 blur-[68px] transition-colors duration-700"
        style={{
          background: `radial-gradient(ellipse 58% 72% at 50% 18%, ${accentHex} 0%, rgba(226,179,84,0.18) 46%, transparent 78%)`,
        }}
      />

      {/* Interactive damped cursor spotlight across stage */}
      <div
        ref={spotRef}
        className="hub-cursor-spotlight absolute inset-0"
        style={
          {
            '--spot-accent': `${accentHex}24`,
          } as React.CSSProperties
        }
      />

      {/* Subtle architectural perspective floor grid under the 3D orbital stage */}
      <div className="hub-floor-grid absolute inset-x-0 bottom-0 h-[44vh]" />

      {/* Precision rotating celestial astrolabe & orbital trajectory SVG */}
      <div
        ref={ringsRef}
        className="absolute inset-0 flex items-center justify-center will-change-transform"
      >
        <svg
          viewBox="0 0 1200 720"
          className="h-[min(86vh,760px)] w-[min(96vw,1260px)] overflow-visible opacity-75"
          fill="none"
        >
          <defs>
            <linearGradient id="hubOrbitGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor={accentHex} stopOpacity="0" />
              <stop offset="28%" stopColor={accentHex} stopOpacity="0.45" />
              <stop offset="50%" stopColor="#FFF4D1" stopOpacity="0.85" />
              <stop offset="72%" stopColor={accentHex} stopOpacity="0.45" />
              <stop offset="100%" stopColor={accentHex} stopOpacity="0" />
            </linearGradient>
            <linearGradient id="hubBeamGrad" x1="50%" y1="0%" x2="50%" y2="100%">
              <stop offset="0%" stopColor={accentHex} stopOpacity="0.22" />
              <stop offset="55%" stopColor={accentHex} stopOpacity="0.05" />
              <stop offset="100%" stopColor={accentHex} stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Main 3D elliptical orbital track with traveling luminous light streaks */}
          <ellipse
            cx="600"
            cy="395"
            rx="530"
            ry="152"
            stroke="rgba(255,255,255,0.065)"
            strokeWidth="1"
          />
          <ellipse
            cx="600"
            cy="395"
            rx="530"
            ry="152"
            stroke="url(#hubOrbitGrad)"
            strokeWidth="1.6"
            className={reducedMotion ? undefined : 'hub-orbit-comet'}
          />
          <ellipse
            cx="600"
            cy="395"
            rx="410"
            ry="114"
            stroke="rgba(226,179,84,0.12)"
            strokeWidth="1"
            strokeDasharray="4 10"
          />

          {/* Slow-rotating outer celestial compass ring */}
          <g className={reducedMotion ? undefined : 'hub-astrolabe-cw'} style={{ transformOrigin: '600px 360px' }}>
            <circle
              cx="600"
              cy="360"
              r="325"
              stroke="rgba(226,179,84,0.12)"
              strokeWidth="1"
              strokeDasharray="2 14"
            />
            <circle
              cx="600"
              cy="360"
              r="305"
              stroke="rgba(255,255,255,0.045)"
              strokeWidth="1"
            />
            {Array.from({ length: 12 }).map((_, idx) => {
              const deg = idx * 30;
              return (
                <line
                  key={deg}
                  x1="600"
                  y1="30"
                  x2="600"
                  y2={idx % 3 === 0 ? '48' : '40'}
                  stroke={idx % 3 === 0 ? 'rgba(226,179,84,0.45)' : 'rgba(255,255,255,0.18)'}
                  strokeWidth={idx % 3 === 0 ? '1.5' : '1'}
                  transform={`rotate(${deg} 600 360)`}
                />
              );
            })}
          </g>

          {/* Counter-rotating inner aperture reticle */}
          <g className={reducedMotion ? undefined : 'hub-astrolabe-ccw'} style={{ transformOrigin: '600px 360px' }}>
            <circle
              cx="600"
              cy="360"
              r="228"
              stroke="rgba(226,179,84,0.16)"
              strokeWidth="1"
              strokeDasharray="48 110 14 90"
            />
          </g>

          {/* Cinema viewfinder corner registration marks */}
          <g stroke="rgba(226,179,84,0.28)" strokeWidth="1.2">
            <path d="M 110 110 L 110 86 L 134 86" />
            <path d="M 1090 110 L 1090 86 L 1066 86" />
            <path d="M 110 610 L 110 634 L 134 634" />
            <path d="M 1090 610 L 1090 634 L 1066 634" />
          </g>
        </svg>
      </div>

      {/* 60fps Interactive Gilded Dust & Bokeh Canvas */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
};
