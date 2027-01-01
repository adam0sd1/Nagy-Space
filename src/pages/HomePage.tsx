import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, BarChart3, CheckCircle2, ChevronDown, Eraser, Flame,
  Hand, History, MessageCircleQuestion, PenTool, Play, Radio, Rocket, Sigma,
  Sparkles, Swords, Target, Trophy, Users, Zap
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { HashLink, navigate } from '../router';
import { useAuth } from '../state/auth';

/*
 * Nagy-Space home V2 — full-viewport scenes, no header/footer.
 * Each scene = exactly 100dvw x 100dvh, overflow hidden, content scaled
 * with clamp()/vmin so nothing exceeds any screen (390x844 .. 1920x1080).
 * Layered 3D code animation: bg image (slow zoom + parallax) -> SVG orbit
 * rings/planets (mid, counter-rotating) -> canvas particles -> floating
 * glass chips (foreground, static, parallax only). Navigation is
 * inward zoom: wheel (one scene per gesture, locked), keys, swipe, dots.
 */

const SCENES = [
  { id: 'hero', label: 'البداية' },
  { id: 'live', label: 'لايف' },
  { id: 'interact', label: 'تفاعل' },
  { id: 'points', label: 'نقاط' },
  { id: 'more', label: 'مميزات' },
  { id: 'join', label: 'ادخل' }
] as const;
const COUNT = SCENES.length;
const LOCK_MS = 1150;

const PEN_COLORS = [
  { hex: '#38BDF8', label: 'قلم سماوي' },
  { hex: '#FBBF24', label: 'قلم دهبي' },
  { hex: '#34D399', label: 'قلم أخضر' }
] as const;

interface Reaction { id: number; emoji: string; label: string; x: number }

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050A18]';
const primaryCta = `inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-l from-[#2E7CF6] to-[#38BDF8] px-[clamp(1.2rem,3.2vmin,2rem)] py-[clamp(.65rem,1.8vmin,.95rem)] text-[clamp(.95rem,2.4vmin,1.15rem)] font-black text-[#04122B] shadow-[0_16px_44px_-10px_rgba(56,189,248,.8)] transition hover:-translate-y-0.5 active:scale-[.98] ${focusRing}`;
const ghostCta = `inline-flex items-center justify-center gap-2 rounded-full border border-[#38BDF8]/40 bg-[#0A1226]/60 px-[clamp(1.1rem,3vmin,1.8rem)] py-[clamp(.65rem,1.8vmin,.95rem)] text-[clamp(.95rem,2.4vmin,1.1rem)] font-extrabold text-[#F4F7FF] backdrop-blur-md transition hover:border-[#38BDF8] hover:bg-[#101B36]/80 active:scale-[.98] ${focusRing}`;
const h1 = 'font-black leading-[1.12] text-[#F4F7FF] text-[clamp(1.8rem,8.2vmin,5.2rem)] drop-shadow-[0_6px_30px_rgba(0,0,0,.65)]';
const h2 = 'font-black leading-[1.15] text-[#F4F7FF] text-[clamp(1.55rem,7.4vmin,4.4rem)] drop-shadow-[0_6px_30px_rgba(0,0,0,.65)]';
const sub = 'text-[#C9D8F5] font-semibold leading-relaxed text-[clamp(1rem,2.9vmin,1.35rem)] max-w-[42rem] drop-shadow-[0_2px_14px_rgba(0,0,0,.8)]';
const kicker = 'inline-flex items-center gap-2 rounded-full border border-[#38BDF8]/35 bg-[#050A18]/55 px-4 py-1.5 text-[clamp(.8rem,2.2vmin,.95rem)] font-extrabold text-[#7DD3FC] backdrop-blur-md';

/* Mid layer: counter-rotating orbit rings + planets (pure SVG/CSS). */
const Orbits: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg viewBox="0 0 800 800" aria-hidden="true" className={`pointer-events-none absolute ${className}`}>
    <g className="ns-spin-slow" style={{ transformOrigin: '400px 400px' }}>
      <circle cx="400" cy="400" r="330" fill="none" stroke="rgba(56,189,248,.28)" strokeWidth="1.5" strokeDasharray="3 10" />
      <circle cx="730" cy="400" r="13" fill="#38BDF8" opacity=".9" />
      <circle cx="730" cy="400" r="26" fill="none" stroke="rgba(56,189,248,.5)" strokeWidth="2" />
      <circle cx="140" cy="215" r="7" fill="#FBBF24" opacity=".95" />
    </g>
    <g className="ns-spin-rev" style={{ transformOrigin: '400px 400px' }}>
      <ellipse cx="400" cy="400" rx="255" ry="150" fill="none" stroke="rgba(46,124,246,.4)" strokeWidth="1.5" />
      <circle cx="655" cy="400" r="9" fill="#2E7CF6" />
      <circle cx="250" cy="505" r="5" fill="#F4F7FF" opacity=".85" />
    </g>
    <circle cx="400" cy="400" r="190" fill="none" stroke="rgba(56,189,248,.16)" strokeWidth="1.5" strokeDasharray="2 8" />
  </svg>
);

/* Foreground glass chip: static (no float), depth parallax only. */
const Chip: React.FC<{
  className?: string; depth?: number; delay?: string; children: React.ReactNode;
}> = ({ className = '', depth = 26, delay = '0s', children }) => (
  <div
    aria-hidden="true"
    className={`ns-glass pointer-events-none absolute z-20 flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-sm font-extrabold text-[#F4F7FF] ${className}`}
    style={{

      transform: `translate3d(calc(var(--px,0) * ${-depth}px), calc(var(--py,0) * ${-depth * 0.7}px), 0)`,
      transition: 'transform .45s cubic-bezier(.22,1,.36,1)'
    }}
  >
    <span className="flex items-center gap-2">{children}</span>
  </div>
);

export const HomePage: React.FC = () => {
  const { user, profile } = useAuth();
  const [scene, setScene] = useState(0);
  const [reduced, setReduced] = useState(false);
  const [roomCode, setRoomCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [hintDismissed, setHintDismissed] = useState(false);
  const sceneRef = useRef(0);
  const lockUntilRef = useRef(0);
  const wheelAccumRef = useRef(0);
  const wheelQuietRef = useRef<number | undefined>(undefined);
  const wheelBlockedRef = useRef(false);
  const lastWheelAtRef = useRef(0);
  const seenWheelEventsRef = useRef(new WeakSet<Event>());
  const lastNativeWheelAtRef = useRef(0);
  const scrollFallbackAtRef = useRef(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const particlesRef = useRef<HTMLCanvasElement | null>(null);
  const touchRef = useRef<{ x: number; y: number } | null>(null);
  const touchLastYRef = useRef<number | null>(null);
  const touchBlockedUntilRef = useRef(0);
  /* Portal-entry progress (scene 0): target from scroll, current lerped in rAF. */
  const portalTargetRef = useRef(0);
  const portalCurrentRef = useRef(0);
  const portalAutoRef = useRef(false);
  const portalSettleRef = useRef<number | undefined>(undefined);
  const entryBlockedRef = useRef(false);
  const portalBgRef = useRef<HTMLDivElement | null>(null);
  const heroCopyRef = useRef<HTMLDivElement | null>(null);
  const heroChipsRef = useRef<HTMLDivElement | null>(null);
  const portalGlowRef = useRef<HTMLDivElement | null>(null);
  const portalFlashRef = useRef<HTMLDivElement | null>(null);
  const planetRef = useRef<HTMLDivElement | null>(null);
  const planetSurfaceRef = useRef<SVGGElement | null>(null);
  const planetRingRef = useRef<SVGPathElement | null>(null);
  const planetGlowRef = useRef<HTMLDivElement | null>(null);
  const meteorRef = useRef<HTMLDivElement | null>(null);
  const roomInputRef = useRef<HTMLInputElement | null>(null);
  const hintDismissedRef = useRef(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const fn = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);

  const goTo = useCallback((next: number, force = false) => {
    const clamped = Math.max(0, Math.min(COUNT - 1, next));
    if (clamped === sceneRef.current) return;
    const now = Date.now();
    if (!force && now < lockUntilRef.current) return;
    lockUntilRef.current = now + LOCK_MS;
    wheelAccumRef.current = 0;
    window.clearTimeout(portalSettleRef.current);
    if (clamped !== 0) { portalTargetRef.current = 0; portalCurrentRef.current = 0; portalAutoRef.current = false; }
    sceneRef.current = clamped;
    setScene(clamped);
    setHintDismissed(true);
  }, []);
  const next = useCallback(() => {
    if (sceneRef.current === 0 && !reduced) { portalAutoRef.current = true; portalTargetRef.current = 1; return; }
    goTo(sceneRef.current + 1);
  }, [goTo, reduced]);
  const prev = useCallback(() => goTo(sceneRef.current - 1), [goTo]);

  /* Settle: a small scroll notch must not stall mid-entry. Once wheel
     input stops for ~180ms, either auto-complete the entry (progress
     past 12%) or ease back out to rest. */
  const schedulePortalSettle = useCallback(() => {
    window.clearTimeout(portalSettleRef.current);
    portalSettleRef.current = window.setTimeout(() => {
      if (sceneRef.current !== 0) return;
      const p = Math.max(portalTargetRef.current, portalCurrentRef.current);
      if (p <= 0.001 || p >= 0.999) return;
      portalAutoRef.current = true;
      portalTargetRef.current = p > 0.12 ? 1 : 0;
    }, 180);
  }, []);


  /* Portal entry animation loop: lerps progress, drives bg/copy/flash
     via direct style writes (no React re-render per frame). */
  useEffect(() => {
    if (reduced) return;
    let raf = 0;
    let lastTime = 0;
    const tick = (time: number) => {
      raf = requestAnimationFrame(tick);
      const dt = lastTime ? Math.min(50, time - lastTime) : 16.7;
      lastTime = time;
      if (sceneRef.current !== 0) return;
      const target = portalTargetRef.current;
      const cur = portalCurrentRef.current;
      /* Auto-complete runs at a steady rate for most of the entry, then
         eases out through the final segment (p > 0.8) so arriving at
         the next scene never feels abrupt. The rate floor keeps the
         transition completing instead of asymptotically stalling.
         Manual scroll stays scrubbed via a frame-rate-independent lerp
         (tau 160ms) following the target. */
      let nextP: number;
      if (portalAutoRef.current) {
        const tail = target > cur ? Math.max(0, Math.min(1, (cur - 0.8) / 0.2)) : 0;
        const tailEase = tail * tail * (3 - 2 * tail);
        const step = (dt / 2000) * (1 - tailEase * 0.68);
        nextP = target > cur ? Math.min(target, cur + step) : Math.max(target, cur - step);
      } else {
        nextP = cur + (target - cur) * (1 - Math.exp(-dt / 160));
      }
      portalCurrentRef.current = Math.abs(target - nextP) < 0.0008 ? target : nextP;
      const p = portalCurrentRef.current;
      const ease = p * p * (3 - 2 * p);
      if (portalBgRef.current) {
        portalBgRef.current.style.transform = `scale(${1 + ease * 1.65})`;
        portalBgRef.current.style.filter = `brightness(${1 + ease * 0.35}) saturate(${1 + ease * 0.25})`;
      }
      if (heroCopyRef.current) {
        const o = Math.max(0, 1 - Math.max(0, p - 0.15) * 1.9);
        heroCopyRef.current.style.opacity = String(o);
        heroCopyRef.current.style.transform = `translateY(${-p * 46}px) scale(${1 + p * 0.38})`;
        heroCopyRef.current.style.filter = `blur(${p * 7}px)`;
        heroCopyRef.current.style.pointerEvents = p > 0.12 ? 'none' : 'auto';
      }
      if (heroChipsRef.current) heroChipsRef.current.style.opacity = String(Math.max(0, 1 - p * 2.2));
      /* Small planet foreground: camera flies INTO the portal, so the
         planet moves OPPOSITE — toward/past the camera, growing fast,
         drifting bottom-left and exiting the frame edge by p~0.85
         («بعدي من جنب الكوكب الصغير»). Parallax faster than the bg.
         Reverse scroll brings it back. Idle: only a faint ring/glow
         shimmer, no float. */
      if (planetRef.current) {
        const q = Math.min(1, p / 0.85);
        const qe = q * q * (3 - 2 * q);
        const px = 24 - 44 * Math.pow(q, 1.6);
        const py = 64 + 32 * Math.pow(q, 1.5);
        const ps = 1 + 3.4 * Math.pow(q, 2.2);
        planetRef.current.style.transform =
          `translate3d(calc(${px}vw - 50% + var(--px,0) * -20px), calc(${py}dvh - 50% + var(--py,0) * -14px), 0) rotate(${-3 - 11 * qe}deg) scale(${ps})`;
        planetRef.current.style.opacity = String(q < 0.72 ? 1 : Math.max(0, 1 - (q - 0.72) / 0.28));
        planetRef.current.style.filter = q > 0.65 ? `blur(${(q - 0.65) * 16}px) brightness(${1 + (q - 0.65) * 0.7})` : 'none';
        if (planetSurfaceRef.current) {
          planetSurfaceRef.current.style.transform = `rotate(${-7 * qe}deg)`;
        }
        const shimmer = 0.5 + 0.5 * Math.sin(time * 0.0016);
        if (planetRingRef.current) planetRingRef.current.style.opacity = String(0.78 + shimmer * 0.22);
        if (planetGlowRef.current) planetGlowRef.current.style.opacity = String(0.45 + shimmer * 0.2 + q * 0.25);
      }
      /* Meteor: scroll-driven only, crosses LEFT -> RIGHT with a slight
         downward diagonal across p 0.08..0.75. It fades in quickly,
         holds at full opacity for most of the crossing, then fades out
         near the right edge. Reverse scroll retraces it. */
      if (meteorRef.current) {
        const mp = Math.max(0, Math.min(1, (p - 0.08) / 0.67));
        const mx = -30 + 146 * mp;
        const my = 10 + 21 * mp;
        const fadeIn = Math.min(1, mp / 0.14);
        const fadeOut = Math.min(1, (1 - mp) / 0.16);
        const fade = Math.min(fadeIn, fadeOut);
        meteorRef.current.style.transform =
          `translate3d(${mx}vw, ${my}dvh, 0) rotate(11deg) scale(${1.2 + mp * 0.7})`;
        meteorRef.current.style.opacity = String(fade * fade * (3 - 2 * fade));
      }
      if (p > 0.02 && !hintDismissedRef.current) { hintDismissedRef.current = true; setHintDismissed(true); }
      if (portalGlowRef.current) {
        const pulse = 0.55 + 0.45 * Math.sin(time * 0.0022);
        portalGlowRef.current.style.opacity = String(0.35 + pulse * 0.25 + ease * 0.4);
        portalGlowRef.current.style.transform = `translate(-50%,-50%) scale(${1 + ease * 1.9 + pulse * 0.05})`;
      }
      if (portalFlashRef.current) {
        const f = Math.max(0, (p - 0.86) / 0.14);
        portalFlashRef.current.style.opacity = String(f * f * 0.92);
      }
      if (target >= 1 && p > 0.985) {
        portalAutoRef.current = false;
        window.clearTimeout(portalSettleRef.current);
        goTo(1, true);
        /* Overshoot guard: momentum from the entry gesture must not carry
           into scene 3 — block wheel until the lock expires AND a 600ms
           quiet gap passes; touch blocked for lock + 600ms too. */
        wheelBlockedRef.current = true;
        entryBlockedRef.current = true;
        wheelAccumRef.current = 0;
        lastWheelAtRef.current = Date.now();
        touchBlockedUntilRef.current = Date.now() + LOCK_MS + 600;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduced, goTo]);

  /* Wheel: ONE scene per gesture. Accumulate, fire once, then hard-lock
     through the transition + require a quiet gap before re-arming, so a
     big trackpad fling can never skip stations (V1 bug). */
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      /* Same event reaches both document and window capture listeners. */
      if (seenWheelEventsRef.current.has(e)) return;
      seenWheelEventsRef.current.add(e);
      lastNativeWheelAtRef.current = Date.now();
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select')) return;
      e.preventDefault();
      /* Normalize line/page deltas and cap per-event magnitude so one
         full-page fling can't blast through multiple scenes. */
      const rawDelta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const deltaY = Math.max(-120, Math.min(120, rawDelta));
      if (sceneRef.current === 0 && !reduced) {
        portalAutoRef.current = false;
        portalTargetRef.current = Math.max(0, Math.min(1, portalTargetRef.current + deltaY / 300));
        lastWheelAtRef.current = Date.now();
        schedulePortalSettle();
        return;
      }
      const now = Date.now();
      const quietGap = now - lastWheelAtRef.current;
      lastWheelAtRef.current = now;
      const quietNeeded = entryBlockedRef.current ? 600 : 400;
      window.clearTimeout(wheelQuietRef.current);
      wheelQuietRef.current = window.setTimeout(() => {
        wheelAccumRef.current = 0;
        if (Date.now() >= lockUntilRef.current) { wheelBlockedRef.current = false; entryBlockedRef.current = false; }
      }, quietNeeded);
      /* After firing, ignore ALL wheel events (incl. trackpad momentum)
         until the 1150ms lock has expired AND a quiet gap with zero
         wheel events has passed (600ms after portal entry, else 400ms). */
      if (wheelBlockedRef.current) {
        if (now >= lockUntilRef.current && quietGap >= quietNeeded) {
          wheelBlockedRef.current = false;
          entryBlockedRef.current = false;
          wheelAccumRef.current = 0;
        } else {
          wheelAccumRef.current = 0;
          return;
        }
      } else if (now < lockUntilRef.current) {
        wheelAccumRef.current = 0;
        return;
      }
      wheelAccumRef.current += deltaY;
      /* Returning from scene 2 to the portal needs a deliberate gesture:
         a small scroll-up must not snap straight back into scene 1. */
      const upThreshold = sceneRef.current === 1 ? 170 : 48;
      if (wheelAccumRef.current > 48) { wheelBlockedRef.current = true; wheelAccumRef.current = 0; next(); }
      else if (wheelAccumRef.current < -upThreshold) { wheelBlockedRef.current = true; wheelAccumRef.current = 0; prev(); }
    };
    /* Listen on BOTH document and window, capture phase: the gesture is
       caught no matter which element is focused/hovered or whether the
       page sits in an iframe preview — no click-to-focus needed first. */
    document.addEventListener('wheel', onWheel, { passive: false, capture: true });
    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
    /* Legacy mousewheel fallback (old engines); suppressed when a real
       wheel event just fired so Chrome never double-handles a gesture. */
    const onMouseWheel = (e: Event) => {
      if (Date.now() - lastNativeWheelAtRef.current < 120) return;
      const mw = e as WheelEvent & { wheelDelta?: number };
      const deltaY = -(mw.wheelDelta ?? 0);
      if (!deltaY) return;
      onWheel({ ...mw, deltaY, deltaMode: 0, target: mw.target, preventDefault: () => mw.preventDefault() } as WheelEvent);
    };
    document.addEventListener('mousewheel', onMouseWheel, { passive: false, capture: true });
    /* Native-scroll fallback: if some embedding lets the document itself
       scroll instead of delivering wheel events, map that movement to a
       scene change and snap the document back to the top. */
    const onNativeScroll = () => {
      const y = window.scrollY || document.documentElement.scrollTop;
      if (Math.abs(y) < 24) return;
      window.scrollTo(0, 0);
      const now = Date.now();
      if (now - scrollFallbackAtRef.current < LOCK_MS) return;
      scrollFallbackAtRef.current = now;
      if (y > 0) next(); else prev();
    };
    window.addEventListener('scroll', onNativeScroll, { passive: true });
    document.addEventListener('scroll', onNativeScroll, { passive: true });
    return () => {
      document.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('wheel', onWheel, { capture: true });
      document.removeEventListener('mousewheel', onMouseWheel, { capture: true });
      window.removeEventListener('scroll', onNativeScroll);
      document.removeEventListener('scroll', onNativeScroll);
    };
  }, [next, prev, reduced, schedulePortalSettle]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (seenWheelEventsRef.current.has(e)) return;
      seenWheelEventsRef.current.add(e);
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (['ArrowDown', 'ArrowLeft', 'PageDown'].includes(e.key)) { e.preventDefault(); next(); }
      else if (['ArrowUp', 'ArrowRight', 'PageUp'].includes(e.key)) { e.preventDefault(); prev(); }
      else if (e.key === 'Home') { e.preventDefault(); goTo(0, true); }
      else if (e.key === 'End') { e.preventDefault(); goTo(COUNT - 1, true); }
    };
    document.addEventListener('keydown', onKey, { capture: true });
    window.addEventListener('keydown', onKey, { capture: true });
    return () => {
      document.removeEventListener('keydown', onKey, { capture: true });
      window.removeEventListener('keydown', onKey, { capture: true });
    };
  }, [next, prev, goTo]);

  /* Canvas particle starfield (foreground dust, drifts upward). */
  useEffect(() => {
    const canvas = particlesRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let w = 0; let h = 0;
    const parts = Array.from({ length: 90 }, (_, i) => ({
      x: ((i * 37.31 + 11) % 100) / 100,
      y: ((i * 53.77 + 7) % 100) / 100,
      r: 0.7 + (i % 3) * 0.7,
      s: 0.008 + (i % 5) * 0.004,
      ph: (i % 12) * 0.52,
      amber: i % 9 === 0
    }));
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.max(1, w * dpr); canvas.height = Math.max(1, h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);
    const draw = (time: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const p of parts) {
        const yy = reduced ? p.y : (p.y - (time / 1000) * p.s + 1) % 1;
        const tw = 0.35 + 0.65 * Math.abs(Math.sin(time / 900 + p.ph));
        ctx.beginPath();
        ctx.arc(p.x * w, yy * h, p.r, 0, Math.PI * 2);
        ctx.fillStyle = p.amber ? `rgba(251,191,36,${0.75 * tw})` : `rgba(125,211,252,${0.8 * tw})`;
        ctx.fill();
      }
      if (!reduced) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  }, [reduced]);

  /* On mount: guards start clean (no stale lock/block from a previous
     mount) and the root takes focus so keyboard/wheel work immediately
     without the user clicking a slide first. */
  useEffect(() => {
    lockUntilRef.current = 0;
    wheelBlockedRef.current = false;
    entryBlockedRef.current = false;
    wheelAccumRef.current = 0;
    touchBlockedUntilRef.current = 0;
    const ae = document.activeElement as HTMLElement | null;
    if (!ae || ae === document.body) rootRef.current?.focus({ preventScroll: true });
  }, []);

  const focusRootUnlessInteractive = (target: EventTarget | null) => {
    const t = target as HTMLElement | null;
    if (t?.closest('input, textarea, select, button, a, canvas, [contenteditable="true"]')) return;
    if (document.activeElement !== rootRef.current) rootRef.current?.focus({ preventScroll: true });
  };

  const onMouseMove = (e: React.MouseEvent) => {
    /* Hovering alone reclaims focus if it was lost to <body>. */
    if (!document.activeElement || document.activeElement === document.body) {
      rootRef.current?.focus({ preventScroll: true });
    }
    if (reduced || !rootRef.current) return;
    const r = rootRef.current.getBoundingClientRect();
    rootRef.current.style.setProperty('--px', (((e.clientX - r.left) / r.width - 0.5) * 2).toFixed(3));
    rootRef.current.style.setProperty('--py', (((e.clientY - r.top) / r.height - 0.5) * 2).toFixed(3));
  };

  const onTouchStart = (e: TouchEvent) => {
    if (seenWheelEventsRef.current.has(e)) return;
    seenWheelEventsRef.current.add(e);
    if (Date.now() < touchBlockedUntilRef.current) { touchRef.current = null; touchLastYRef.current = null; return; }
    const t = e.target as HTMLElement;
    if (t.closest?.('canvas, input, textarea, button, a, [data-no-swipe]')) { touchRef.current = null; return; }
    touchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    touchLastYRef.current = e.touches[0].clientY;
  };
  const onTouchMove = (e: TouchEvent) => {
    if (seenWheelEventsRef.current.has(e)) return;
    seenWheelEventsRef.current.add(e);
    const t = e.target as HTMLElement | null;
    if (!t?.closest?.('input, textarea, select, canvas, [data-no-swipe]')) e.preventDefault();
    if (sceneRef.current !== 0 || reduced || touchLastYRef.current === null) return;
    const y = e.touches[0].clientY;
    const dy = Math.max(-60, Math.min(60, touchLastYRef.current - y));
    touchLastYRef.current = y;
    portalAutoRef.current = false;
    portalTargetRef.current = Math.max(0, Math.min(1, portalTargetRef.current + dy / 150));
    schedulePortalSettle();
  };
  const onTouchEnd = (e: TouchEvent) => {
    if (seenWheelEventsRef.current.has(e)) return;
    seenWheelEventsRef.current.add(e);
    const s = touchRef.current; touchRef.current = null;
    if (!s) return;
    touchLastYRef.current = null;
    if (sceneRef.current === 0 && !reduced) {
      /* Snap: past 12% enter, otherwise ease back out (same as wheel settle). */
      window.clearTimeout(portalSettleRef.current);
      portalAutoRef.current = true;
      portalTargetRef.current = Math.max(portalTargetRef.current, portalCurrentRef.current) > 0.12 ? 1 : 0;
      return;
    }
    if (Date.now() < touchBlockedUntilRef.current || Date.now() < lockUntilRef.current) return;
    const dy = s.y - e.changedTouches[0].clientY;
    const dx = s.x - e.changedTouches[0].clientX;
    const swipeThreshold = dy < 0 && sceneRef.current === 1 ? 115 : 52;
    if (Math.abs(dy) > swipeThreshold && Math.abs(dy) > Math.abs(dx) * 1.35) { if (dy > 0) next(); else prev(); }
  };

  useEffect(() => {
    document.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    document.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
    return () => {
      document.removeEventListener('touchstart', onTouchStart, { capture: true });
      window.removeEventListener('touchstart', onTouchStart, { capture: true });
      document.removeEventListener('touchmove', onTouchMove, { capture: true });
      window.removeEventListener('touchmove', onTouchMove, { capture: true });
      document.removeEventListener('touchend', onTouchEnd, { capture: true });
      window.removeEventListener('touchend', onTouchEnd, { capture: true });
    };
  });

  /* ---------- Demo state: draw board + quiz XP (logic kept from V1) ---------- */
  const boardRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const dprRef = useRef(1);
  const starterRef = useRef(false);
  const [pen, setPen] = useState<string>(PEN_COLORS[0].hex);
  const [xp, setXp] = useState(120);
  const [streak, setStreak] = useState(3);
  const [answer, setAnswer] = useState<number | null>(null);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const reactionId = useRef(1);

  const syncBoard = useCallback(() => {
    const c = boardRef.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    dprRef.current = dpr;
    const nw = Math.round(rect.width * dpr); const nh = Math.round(rect.height * dpr);
    if (c.width !== nw || c.height !== nh) {
      const prevC = document.createElement('canvas');
      prevC.width = c.width; prevC.height = c.height;
      prevC.getContext('2d')?.drawImage(c, 0, 0);
      c.width = nw; c.height = nh;
      const ctx = c.getContext('2d');
      if (ctx) { ctx.scale(dpr, dpr); if (prevC.width) ctx.drawImage(prevC, 0, 0, rect.width, rect.height); }
    }
  }, []);

  useEffect(() => {
    window.addEventListener('resize', syncBoard);
    return () => window.removeEventListener('resize', syncBoard);
  }, [syncBoard]);

  useEffect(() => {
    if (scene !== 2) return;
    const t = window.setTimeout(() => {
      syncBoard();
      if (starterRef.current) return;
      const c = boardRef.current; const ctx = c?.getContext('2d');
      if (!c || !ctx) return;
      const rect = c.getBoundingClientRect();
      if (rect.width < 40) return;
      starterRef.current = true;
      ctx.save();
      ctx.strokeStyle = '#38BDF8'; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(56,189,248,.6)'; ctx.shadowBlur = 10;
      ctx.beginPath();
      const y = rect.height * 0.62;
      ctx.moveTo(rect.width * 0.12, y);
      ctx.bezierCurveTo(rect.width * 0.3, y - 40, rect.width * 0.5, y + 32, rect.width * 0.72, y - 18);
      ctx.stroke();
      ctx.strokeStyle = '#FBBF24'; ctx.shadowColor = 'rgba(251,191,36,.6)';
      ctx.beginPath(); ctx.arc(rect.width * 0.76, y - 22, 5, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }, reduced ? 60 : 500);
    return () => window.clearTimeout(t);
  }, [scene, reduced, syncBoard]);

  const boardPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = boardRef.current!;
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * (c.width / dprRef.current),
      y: ((e.clientY - rect.top) / rect.height) * (c.height / dprRef.current)
    };
  };
  const boardDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    boardRef.current?.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = boardPoint(e); lastPtRef.current = pt;
    const ctx = boardRef.current?.getContext('2d');
    if (ctx) { ctx.fillStyle = pen; ctx.beginPath(); ctx.arc(pt.x, pt.y, 1.9, 0, Math.PI * 2); ctx.fill(); }
  };
  const boardMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPtRef.current) return;
    const ctx = boardRef.current?.getContext('2d');
    if (!ctx) return;
    const pt = boardPoint(e);
    ctx.save();
    ctx.strokeStyle = pen; ctx.lineWidth = 3.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.shadowColor = `${pen}99`; ctx.shadowBlur = 9;
    ctx.beginPath(); ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y); ctx.lineTo(pt.x, pt.y); ctx.stroke();
    ctx.restore();
    lastPtRef.current = pt;
  };
  const boardUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false; lastPtRef.current = null;
    setXp((v) => v + 5);
  };
  const clearBoard = () => {
    const c = boardRef.current; const ctx = c?.getContext('2d');
    if (c && ctx) ctx.clearRect(0, 0, c.width, c.height);
  };
  const react = (emoji: string, label: string) => {
    const id = reactionId.current++;
    setReactions((p) => [...p.slice(-7), { id, emoji, label, x: 16 + Math.floor(Math.random() * 66) }]);
    setXp((v) => v + 3);
    window.setTimeout(() => setReactions((p) => p.filter((r) => r.id !== id)), 1100);
  };
  const answerQuiz = (i: number) => {
    if (answer === 1) return;
    setAnswer(i);
    if (i === 1) { setXp((v) => v + 25); setStreak((s) => s + 1); react('🏆', '+25 XP'); }
  };

  const joinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!cleaned) { setCodeError('اكتب الكود اللي المستر بعتهولك وهتدخل في ثانية.'); return; }
    setCodeError('');
    navigate(`/room/${encodeURIComponent(cleaned)}`);
  };
  const jumpToCode = () => {
    goTo(COUNT - 1, true);
    window.setTimeout(() => roomInputRef.current?.focus({ preventScroll: true }), 700);
  };

  const dashRoute = profile?.account_status && profile.account_status !== 'approved'
    ? '/pending'
    : profile?.role === 'admin' ? '/admin' : profile?.role === 'teacher' ? '/teacher' : '/student';
  const dashLabel = profile?.account_status && profile.account_status !== 'approved'
    ? 'تابع حالة طلبك'
    : profile?.role === 'teacher' ? 'افتح مساحتك' : profile?.role === 'admin' ? 'دخول الإدارة' : 'افتح مساحتي';

  /* Inward-zoom scene transform. */
  const sceneStyle = (i: number): React.CSSProperties => {
    const active = i === scene;
    if (reduced) {
      return {
        opacity: active ? 1 : 0, visibility: active ? 'visible' : 'hidden',
        pointerEvents: active ? 'auto' : 'none',
        transition: `opacity 200ms ease, visibility 0s linear ${active ? '0s' : '200ms'}`
      };
    }
    return {
      opacity: active ? 1 : 0,
      visibility: active ? 'visible' : 'hidden',
      pointerEvents: active ? 'auto' : 'none',
      transform: active ? 'scale(1)' : i < scene ? 'scale(1.28)' : 'scale(0.8)',
      filter: active ? 'blur(0px)' : 'blur(14px)',
      transition: `opacity 820ms cubic-bezier(.22,.9,.28,1), transform 950ms cubic-bezier(.22,.9,.28,1), filter 820ms ease, visibility 0s linear ${active ? '0s' : '950ms'}`
    };
  };
  const rise = (i: number, delay = 0) => ({
    className: scene === i && !reduced ? 'ns-home-rise' : undefined,
    style: { animationDelay: `${delay}ms` } as React.CSSProperties
  });

  /* Scene background: image layer with slow zoom + counter parallax. */
  const Bg: React.FC<{ src: string; pos?: string; dim?: string }> = ({ src, pos = 'center', dim = 'from-[#050A18]/72 via-[#050A18]/38 to-[#050A18]/88' }) => (
    <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
      <div
        className="absolute -inset-[4%]"
        style={{
          transform: 'translate3d(calc(var(--px,0) * 12px), calc(var(--py,0) * 8px), 0)',
          transition: 'transform .6s cubic-bezier(.22,1,.36,1)'
        }}
      >
        <img src={src} alt="" className="ns-bg-zoom h-full w-full object-cover" style={{ objectPosition: pos }} />
      </div>
      <div className={`absolute inset-0 bg-gradient-to-b ${dim}`} />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_42%,rgba(5,10,24,.72)_100%)]" />
    </div>
  );

  const shell = 'ns-shell absolute inset-0 flex h-full w-full flex-col overflow-hidden px-[clamp(1rem,5vw,4rem)] pt-[clamp(4.2rem,11vmin,6rem)] pb-[clamp(4.6rem,12vmin,6.5rem)]';
  const center = 'relative z-10 mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col items-center justify-center text-center gap-[clamp(.7rem,2.4vmin,1.4rem)]';
  const liveBadge = (
    <span className="inline-flex items-center gap-1.5">
      <span className="nb-live-pulse inline-block h-2.5 w-2.5 rounded-full bg-[#FB7185] shadow-[0_0_12px_rgba(251,113,133,.95)]" />
      لايف دلوقتي
    </span>
  );

  return (
    <div
      ref={rootRef}
      dir="rtl"
      tabIndex={-1}
      autoFocus
      onMouseMove={onMouseMove}
      onPointerDown={(e) => focusRootUnlessInteractive(e.target)}
      className="fixed inset-0 h-[100dvh] w-[100dvw] touch-none overflow-hidden bg-[#050A18] text-[#F4F7FF] select-none"
      aria-label="Nagy-Space — حصص فيزياء لايف وتفاعلية"
    >
      {/* Particle dust above scenes, below content controls */}
      <canvas ref={particlesRef} aria-hidden="true" className="pointer-events-none absolute inset-0 z-[5] h-full w-full" />

      {/* Floating corner controls (no header/footer) */}
      <div className="absolute inset-x-0 top-0 z-40 flex items-center justify-between px-[clamp(1rem,4vw,2.5rem)] pt-[clamp(.8rem,2.6vmin,1.4rem)]">
        <HashLink to="/" aria-label="Nagy-Space — الرئيسية" className={`rounded-full px-2 py-1 ${focusRing}`}>
          <BrandLogo size="sm" />
        </HashLink>
        <div className="flex items-center gap-2">
          {user ? (
            <HashLink to={dashRoute} className={`ns-glass rounded-full px-5 py-2.5 text-sm font-extrabold text-[#F4F7FF] transition hover:border-[#38BDF8] ${focusRing}`}>{dashLabel}</HashLink>
          ) : (
            <>
              <HashLink to="/auth" className={`rounded-full px-4 py-2.5 text-sm font-extrabold text-[#C9D8F5] transition hover:text-white ${focusRing}`}>دخول</HashLink>
              <HashLink to="/auth/register" className={`rounded-full bg-gradient-to-l from-[#2E7CF6] to-[#38BDF8] px-5 py-2.5 text-sm font-black text-[#04122B] shadow-[0_10px_30px_-8px_rgba(56,189,248,.8)] transition hover:-translate-y-0.5 ${focusRing}`}>اعمل حسابك</HashLink>
            </>
          )}
        </div>
      </div>

      {/* ============ Scene 0 — Portal entry (scroll zooms through portal) ============ */}
      <section style={sceneStyle(0)} className={`${shell} pt-[clamp(3.8rem,9vmin,5.2rem)]`} aria-hidden={scene !== 0}>
        {/* Portal background: scales up as camera enters */}
        <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
          <div ref={portalBgRef} className="absolute -inset-[3%] will-change-transform" style={{ transformOrigin: '50% 44%' }}>
            <img src="/scene-portal.webp" alt="" className="h-full w-full object-cover" style={{ objectPosition: 'center 44%' }} />
          </div>
          <div className="absolute inset-0 bg-gradient-to-b from-[#050A18]/62 via-transparent to-[#050A18]/82" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_46%,rgba(5,10,24,.66)_100%)]" />
          <div ref={portalGlowRef} className="absolute left-1/2 top-[44%] h-[52vmin] w-[52vmin] rounded-full will-change-transform"
            style={{ transform: 'translate(-50%,-50%)', background: 'radial-gradient(circle, rgba(125,211,252,.5) 0%, rgba(56,189,248,.22) 42%, transparent 70%)', opacity: .5 }} />
        </div>
        <Orbits className="left-1/2 top-[44%] z-[1] h-[min(105vmin,820px)] w-[min(105vmin,820px)] -translate-x-1/2 -translate-y-1/2 opacity-60" />
        {/* Small planet (code-drawn SVG, site palette): foreground layer
            the camera passes beside while entering the portal. Rest
            position left-of-center, below the headline; transform is
            driven by portal progress in the rAF loop. Static under
            reduced motion (rAF loop does not run). */}
        <div ref={planetRef} aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 z-[15] aspect-[400/260] w-[min(36vmin,350px)] will-change-transform"
          style={{ transform: 'translate3d(calc(24vw - 50%), calc(64dvh - 50%), 0) rotate(-3deg)' }}>
          <div ref={planetGlowRef} className="absolute left-1/2 top-1/2 h-[85%] w-[62%] -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{ background: 'radial-gradient(circle, rgba(56,189,248,.42) 0%, rgba(46,124,246,.18) 48%, transparent 72%)', opacity: .55 }} />
          <svg viewBox="0 0 400 260" className="relative h-full w-full" style={{ filter: 'drop-shadow(0 18px 34px rgba(0,0,0,.5))' }}>
            <defs>
              <radialGradient id="nsPlanetBody" cx="34%" cy="28%" r="82%">
                <stop offset="0%" stopColor="#BAE6FD" />
                <stop offset="26%" stopColor="#38BDF8" />
                <stop offset="56%" stopColor="#2E7CF6" />
                <stop offset="84%" stopColor="#0B2A5E" />
                <stop offset="100%" stopColor="#050A18" />
              </radialGradient>
              <linearGradient id="nsPlanetRing" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#FBBF24" stopOpacity=".08" />
                <stop offset="28%" stopColor="#FDE68A" />
                <stop offset="55%" stopColor="#FBBF24" />
                <stop offset="82%" stopColor="#F59E0B" />
                <stop offset="100%" stopColor="#FBBF24" stopOpacity=".08" />
              </linearGradient>
              <radialGradient id="nsPlanetMoon" cx="35%" cy="30%" r="80%">
                <stop offset="0%" stopColor="#E0F2FE" />
                <stop offset="60%" stopColor="#38BDF8" />
                <stop offset="100%" stopColor="#0B2A5E" />
              </radialGradient>
              <clipPath id="nsPlanetClip"><circle cx="200" cy="130" r="78" /></clipPath>
            </defs>
            {/* tiny moons */}
            <circle cx="56" cy="46" r="10" fill="url(#nsPlanetMoon)" opacity=".95" />
            <circle cx="52" cy="43" r="2.6" fill="#0B2A5E" opacity=".35" />
            <circle cx="350" cy="58" r="6.5" fill="#FBBF24" opacity=".9" />
            {/* ring: back half behind the sphere */}
            <g transform="rotate(-14 200 130)">
              <ellipse cx="200" cy="130" rx="172" ry="42" fill="none" stroke="url(#nsPlanetRing)" strokeWidth="11" opacity=".5" />
              <ellipse cx="200" cy="130" rx="150" ry="35" fill="none" stroke="#38BDF8" strokeWidth="2" opacity=".35" />
            </g>
            {/* sphere with surface bands + craters (rotates slightly) */}
            <circle cx="200" cy="130" r="78" fill="url(#nsPlanetBody)" />
            <g ref={planetSurfaceRef} clipPath="url(#nsPlanetClip)" style={{ transformOrigin: '200px 130px' }}>
              <ellipse cx="200" cy="92" rx="86" ry="15" fill="#7DD3FC" opacity=".28" />
              <ellipse cx="196" cy="122" rx="90" ry="13" fill="#050A18" opacity=".22" />
              <ellipse cx="204" cy="150" rx="88" ry="14" fill="#BAE6FD" opacity=".2" />
              <ellipse cx="198" cy="180" rx="80" ry="13" fill="#0B2A5E" opacity=".4" />
              <circle cx="162" cy="104" r="11" fill="#0B2A5E" opacity=".3" />
              <circle cx="159" cy="101" r="8" fill="#7DD3FC" opacity=".22" />
              <circle cx="232" cy="142" r="8" fill="#0B2A5E" opacity=".32" />
              <circle cx="205" cy="82" r="6" fill="#0B2A5E" opacity=".26" />
              <circle cx="176" cy="164" r="6.5" fill="#7DD3FC" opacity=".18" />
            </g>
            <circle cx="200" cy="130" r="78" fill="none" stroke="#7DD3FC" strokeWidth="1.6" opacity=".55" />
            <ellipse cx="168" cy="88" rx="30" ry="16" fill="#FFFFFF" opacity=".28" transform="rotate(-24 168 88)" />
            {/* ring: front arc over the sphere (3D wrap) */}
            <g transform="rotate(-14 200 130)">
              <path ref={planetRingRef} d="M 28 130 A 172 42 0 0 0 372 130" fill="none" stroke="url(#nsPlanetRing)" strokeWidth="11" strokeLinecap="round" opacity=".92" />
              <path d="M 50 130 A 150 35 0 0 0 350 130" fill="none" stroke="#FDE68A" strokeWidth="2" opacity=".55" />
            </g>
          </svg>
        </div>
        {/* Meteor / shooting star: scroll-driven LEFT -> RIGHT crossing,
            hidden at rest and under reduced motion. */}
        <div ref={meteorRef} aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 z-[16] w-[min(230px,42vw)] will-change-transform"
          style={{ transform: 'translate3d(-30vw, 10dvh, 0) rotate(11deg) scale(1.2)', opacity: 0 }}>
          <svg viewBox="0 0 240 36" className="w-full overflow-visible" style={{ filter: 'drop-shadow(0 0 18px rgba(125,211,252,1)) drop-shadow(0 0 44px rgba(56,189,248,.6))' }}>
            <defs>
              <linearGradient id="nsMeteorTrail" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#38BDF8" stopOpacity="0" />
                <stop offset="38%" stopColor="#38BDF8" stopOpacity=".34" />
                <stop offset="68%" stopColor="#7DD3FC" stopOpacity=".78" />
                <stop offset="90%" stopColor="#E0F2FE" stopOpacity="1" />
                <stop offset="100%" stopColor="#FFFFFF" />
              </linearGradient>
              <radialGradient id="nsMeteorHead" cx="42%" cy="42%" r="65%">
                <stop offset="0%" stopColor="#FFFFFF" />
                <stop offset="38%" stopColor="#F0F9FF" />
                <stop offset="68%" stopColor="#BAE6FD" stopOpacity=".92" />
                <stop offset="88%" stopColor="#38BDF8" stopOpacity=".62" />
                <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
              </radialGradient>
            </defs>
            <polygon points="0,18 206,8.5 206,27.5" fill="url(#nsMeteorTrail)" />
            <polygon points="72,18 206,14 206,22" fill="#FFFFFF" opacity=".48" />
            <circle cx="212" cy="18" r="23" fill="url(#nsMeteorHead)" />
            <circle cx="212" cy="18" r="6.4" fill="#FFFFFF" />
          </svg>
        </div>
        {/* Chips balanced on BOTH sides (2 right, 2 left),
            staggered heights, static. */}
        <div ref={heroChipsRef} className="pointer-events-none absolute inset-0 z-20" aria-hidden="true">
          <Chip className="right-[5%] top-[18%] hidden shadow-xl sm:flex" depth={34}>{liveBadge}</Chip>
          <Chip className="right-[6%] bottom-[23%] hidden shadow-xl md:flex" depth={42}><Zap className="h-4 w-4 text-[#FBBF24]" /> +25 XP على كل إجابة صح</Chip>
          <Chip className="left-[4%] top-[25%] hidden shadow-xl sm:flex" depth={48}><span dir="ltr" className="font-bold text-[#7DD3FC]">F = ma</span></Chip>
          <Chip className="left-[5%] bottom-[17%] hidden shadow-xl md:flex" depth={30}><Flame className="h-4 w-4 text-[#FB923C]" /> سلسلة 7 أيام مولّعة</Chip>
        </div>
        {/* Copy on top, fades past camera while entering */}
        <div ref={heroCopyRef} className="relative z-10 mx-auto flex w-full max-w-5xl flex-col items-center text-center gap-[clamp(.45rem,1.6vmin,.9rem)] will-change-transform">
          <span {...rise(0)} className={`${kicker} ${rise(0).className ?? ''}`} style={rise(0).style}><Radio className="h-4 w-4" /> فيزياء لايف.. مش تسجيلات تنام عليها</span>
          <h1 {...rise(0, 90)} className={`font-black leading-[1.15] text-[#F4F7FF] drop-shadow-[0_6px_30px_rgba(0,0,0,.65)] ${rise(0, 90).className ?? ''} text-[clamp(1.5rem,5.4vmin,3.6rem)]`} style={rise(0, 90).style}>
            مش هتتفرج على الحصة..
            <span className="bg-gradient-to-l from-[#38BDF8] via-[#7DD3FC] to-[#FBBF24] bg-clip-text text-transparent"> انت اللي هتلعبها</span>
          </h1>
          <p {...rise(0, 180)} className={`${sub} ${rise(0, 180).className ?? ''} hidden sm:block`} style={rise(0, 180).style}>
            حصة لايف مع المستر، تجاوب وتشارك وتجمّع نقاط وتعدّي صحابك في الترتيب. الفيزياء هنا ماتش، مش محاضرة.
          </p>
          <div {...rise(0, 270)} className={`flex flex-wrap items-center justify-center gap-3 ${rise(0, 270).className ?? ''}`} style={rise(0, 270).style}>
            {user ? (
              <HashLink to={dashRoute} className={primaryCta}><Rocket className="h-5 w-5" /> {dashLabel}</HashLink>
            ) : (
              <HashLink to="/auth/register" className={primaryCta}><Rocket className="h-5 w-5" /> ابدأ أكسب نقاط</HashLink>
            )}
            <button type="button" onClick={jumpToCode} className={ghostCta}>عندي كود حصة</button>
          </div>
        </div>
        {/* Entry flash */}
        <div ref={portalFlashRef} aria-hidden="true" className="pointer-events-none absolute inset-0 z-30 opacity-0"
          style={{ background: 'radial-gradient(circle at 50% 44%, rgba(255,255,255,.98) 0%, rgba(186,230,253,.9) 34%, rgba(56,189,248,.55) 62%, transparent 88%)' }} />
      </section>

      {/* ============ Scene 1 — Live, not recorded ============ */}
      <section style={sceneStyle(1)} className={shell} aria-hidden={scene !== 1}>
        <Bg src="/scene-arena.webp" pos="center 42%" />
        <Orbits className="-left-[18vmin] -top-[18vmin] z-[1] h-[70vmin] w-[70vmin] opacity-50" />
        <Chip className="left-[6%] top-[22%] hidden sm:flex" depth={38}>{liveBadge}</Chip>
        <Chip className="right-[7%] bottom-[26%] hidden md:flex" depth={30} delay=".6s"><Users className="h-4 w-4 text-[#38BDF8]" /> صحابك معاك في نفس اللحظة</Chip>
        <div className={center}>
          <span className={kicker}><Radio className="h-4 w-4" /> الميزة رقم واحد</span>
          <h2 className={h2}>تسجيل؟ لأ يا نجم..
            <br /><span className="text-[#38BDF8]">دي حصة لايف</span>
          </h2>
          <p className={`${sub} ns-hide-short`}>المستر بيشرح وانت قدامه دلوقتي، مش فيديو متسجل من أسبوع. وقفت في حتة؟ اسأل في لحظتها ويرد عليك وانت لسه في المود.</p>
          <div className="grid w-full max-w-3xl grid-cols-1 gap-[clamp(.55rem,1.8vmin,1rem)] sm:grid-cols-3">
            {[
              { icon: Hand, t: 'ارفع إيدك واسأل', d: 'سؤالك بيوصله وهو بيشرح، مش بعد الحصة بيومين.' },
              { icon: MessageCircleQuestion, t: 'أسئلة في قلب الشرح', d: 'المستر يرمي سؤال، والكل يجاوب في نفس الثانية.' },
              { icon: History, t: 'فاتك حاجة؟', d: 'الإعادة موجودة ترجعلها قبل الامتحان على طول.' }
            ].map((f, i) => (
              <div key={f.t} {...rise(1, i * 110)} className={`ns-glass rounded-3xl p-[clamp(.9rem,2.6vmin,1.4rem)] text-right ${rise(1, i * 110).className ?? ''}`} style={rise(1, i * 110).style}>
                <f.icon className="mb-2 h-6 w-6 text-[#38BDF8]" />
                <h3 className="text-[clamp(1rem,2.7vmin,1.2rem)] font-black">{f.t}</h3>
                <p className="mt-1 text-[clamp(.88rem,2.3vmin,1rem)] font-semibold leading-relaxed text-[#A8B6D8]">{f.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ============ Scene 2 — Real interaction (draw demo) ============ */}
      <section style={sceneStyle(2)} className={shell} aria-hidden={scene !== 2}>
        <Bg src="/scene-portal.webp" pos="center" dim="from-[#050A18]/78 via-[#050A18]/52 to-[#050A18]/92" />
        <Orbits className="-right-[20vmin] top-[6vmin] z-[1] h-[64vmin] w-[64vmin] opacity-45" />
        <Chip className="right-[6%] top-[19%] hidden lg:flex" depth={40}><PenTool className="h-4 w-4 text-[#38BDF8]" /> ارسم مع المستر</Chip>
        <Chip className="left-[6%] bottom-[25%] hidden lg:flex" depth={32} delay=".7s"><Sparkles className="h-4 w-4 text-[#FBBF24]" /> كل مشاركة عليها نقاط</Chip>
        <div className={`${center} lg:flex-row lg:text-right lg:gap-[clamp(1.5rem,4vmin,3rem)]`}>
          <div className="flex min-h-0 flex-col items-center gap-[clamp(.6rem,2vmin,1.1rem)] lg:items-start lg:flex-1">
            <span className={kicker}><PenTool className="h-4 w-4" /> الميزة رقم اتنين</span>
            <h2 className={h2}>إيدك على السبورة..
              <br /><span className="text-[#38BDF8]">مش عينك بس</span>
            </h2>
            <p className={`${sub} ns-hide-short hidden sm:block`}>سبورة واحدة الكل بيكتب ويرسم عليها مع المستر. جرّب بنفسك دلوقتي: ارسم أي حاجة، وكل خطوة منك بتتحسبلك نقاط.</p>
            <div className="flex flex-wrap items-center justify-center gap-2 lg:justify-start" data-no-swipe>
              {PEN_COLORS.map((c) => (
                <button key={c.hex} type="button" aria-label={c.label} aria-pressed={pen === c.hex} onClick={() => setPen(c.hex)}
                  className={`h-9 w-9 rounded-full border-2 transition ${pen === c.hex ? 'scale-110 border-white' : 'border-white/25'} ${focusRing}`}
                  style={{ backgroundColor: c.hex }} />
              ))}
              <button type="button" onClick={clearBoard} className={`inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-[#0A1226]/70 px-4 py-2 text-sm font-bold backdrop-blur transition hover:border-[#FB7185] ${focusRing}`}>
                <Eraser className="h-4 w-4" /> امسح
              </button>
              <span className="ns-glass rounded-full px-4 py-2 text-sm font-extrabold text-[#FBBF24]" aria-live="polite">نقاطك: {xp} XP</span>
            </div>
          </div>
          <div className="relative w-full max-w-[min(92vw,560px)] shrink lg:flex-1" data-no-swipe>
            <div className="ns-glass relative overflow-hidden rounded-[1.8rem] p-2">
              <canvas
                ref={boardRef}
                aria-label="سبورة تجريبية — ارسم عليها"
                className="block h-[clamp(150px,34dvh,340px)] w-full touch-none rounded-[1.4rem] bg-[#071026]/85"
                onPointerDown={boardDown} onPointerMove={boardMove}
                onPointerUp={boardUp} onPointerCancel={boardUp} onPointerLeave={boardUp}
              />
              {reactions.map((r) => (
                <span key={r.id} className="nb-float-reaction pointer-events-none absolute bottom-4 z-10 rounded-full bg-[#050A18]/80 px-3 py-1 text-sm font-extrabold" style={{ left: `${r.x}%` }}>
                  {r.emoji} {r.label}
                </span>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-center gap-2" data-no-swipe>
              {([['🔥', 'نار'], ['👏', 'برافو'], ['💡', 'فهمتها']] as const).map(([e, l]) => (
                <button key={l} type="button" onClick={() => react(e, l)} className={`ns-glass rounded-full px-4 py-2 text-sm font-extrabold transition hover:-translate-y-0.5 ${focusRing}`}>{e} {l}</button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ============ Scene 3 — Points & gamification (quiz demo) ============ */}
      <section style={sceneStyle(3)} className={shell} aria-hidden={scene !== 3}>
        <Bg src="/scene-arena.webp" pos="center 30%" dim="from-[#050A18]/80 via-[#050A18]/55 to-[#050A18]/93" />
        <Orbits className="left-1/2 top-1/2 z-[1] h-[min(110vmin,820px)] w-[min(110vmin,820px)] -translate-x-1/2 -translate-y-1/2 opacity-40" />
        <Chip className="right-[6%] top-[20%] hidden md:flex" depth={44}><Trophy className="h-4 w-4 text-[#FBBF24]" /> الأول على المجموعة</Chip>
        <Chip className="left-[6%] top-[34%] hidden lg:flex" depth={34} delay=".6s"><Flame className="h-4 w-4 text-[#FB923C]" /> سلسلة {streak} أيام</Chip>
        <div className={`${center} lg:flex-row lg:text-right lg:gap-[clamp(1.5rem,4vmin,3rem)]`}>
          <div className="flex min-h-0 flex-col items-center gap-[clamp(.6rem,2vmin,1.1rem)] lg:items-start lg:flex-1">
            <span className={kicker}><Swords className="h-4 w-4" /> الميزة رقم تلاتة</span>
            <h2 className={h2}>كل إجابة صح..
              <br /><span className="text-[#FBBF24]">نقط بتكبّرك</span>
            </h2>
            <p className={`${sub} ns-hide-short hidden sm:block`}>نقاط ومستويات وسلسلة حماس وترتيب بينك وبين صحابك. هتلاقي نفسك بتذاكر عشان تكسب، مش عشان مجبر.</p>
            <div className="w-full max-w-md" aria-live="polite">
              <div className="mb-1.5 flex items-center justify-between text-sm font-extrabold">
                <span className="inline-flex items-center gap-1.5"><Zap className="h-4 w-4 text-[#FBBF24]" /> {xp} XP</span>
                <span className="text-[#A8B6D8]">المستوى اللي جاي على {Math.max(0, 200 - xp)} نقطة</span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={Math.min(xp, 200)} aria-valuemin={0} aria-valuemax={200}>
                <div className="h-full rounded-full bg-gradient-to-l from-[#FBBF24] to-[#38BDF8] transition-all duration-700" style={{ width: `${Math.min(100, (xp / 200) * 100)}%` }} />
              </div>
            </div>
          </div>
          <div className="ns-glass relative w-full max-w-[min(92vw,480px)] shrink rounded-[1.8rem] p-[clamp(1rem,3vmin,1.6rem)] text-right lg:flex-1" data-no-swipe>
            <p className="mb-1 inline-flex items-center gap-2 text-sm font-extrabold text-[#FBBF24]"><Target className="h-4 w-4" /> تحدي سريع — جاوب واكسب 25 XP</p>
            <h3 className="text-[clamp(1.1rem,3.2vmin,1.45rem)] font-black leading-snug">وحدة قياس القوة في النظام الدولي هي إيه؟</h3>
            <div className="mt-4 grid gap-2.5">
              {['الجول', 'النيوتن', 'الواط'].map((opt, i) => {
                const chosen = answer === i;
                const correct = i === 1;
                return (
                  <button key={opt} type="button" onClick={() => answerQuiz(i)} aria-pressed={chosen}
                    className={`flex items-center justify-between rounded-2xl border px-5 py-3.5 text-[clamp(1rem,2.8vmin,1.15rem)] font-extrabold transition active:scale-[.99] ${focusRing} ${
                      answer !== null && correct
                        ? 'border-[#34D399] bg-[#34D399]/15 text-[#A7F3D0]'
                        : chosen
                        ? 'border-[#FB7185] bg-[#FB7185]/15 text-[#FECDD3]'
                        : 'border-white/15 bg-[#0A1226]/70 hover:border-[#38BDF8]'
                    }`}>
                    {opt}
                    {answer !== null && correct && <CheckCircle2 className="h-5 w-5 text-[#34D399]" />}
                  </button>
                );
              })}
            </div>
            <p className="mt-3 min-h-[1.6rem] text-[clamp(.92rem,2.5vmin,1.05rem)] font-bold" aria-live="polite">
              {answer === 1
                ? '🏆 صح يا وحش! +25 XP وسلسلتك كبرت. كده الحصة كلها.'
                : answer !== null
                ? 'قربت! دي وحدة تانية.. جرّب تاني، لسه النقط مستنياك.'
                : 'في الحصة الحقيقية الأسئلة دي بتجيلك وانت قاعد مع المستر لايف.'}
            </p>
            {reactions.map((r) => (
              <span key={r.id} className="nb-float-reaction pointer-events-none absolute bottom-4 z-10 rounded-full bg-[#050A18]/85 px-3 py-1 text-sm font-extrabold" style={{ left: `${r.x}%` }}>
                {r.emoji} {r.label}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* ============ Scene 4 — Everything else ============ */}
      <section style={sceneStyle(4)} className={shell} aria-hidden={scene !== 4}>
        <Bg src="/scene-portal.webp" pos="center 60%" dim="from-[#050A18]/82 via-[#050A18]/60 to-[#050A18]/94" />
        <Orbits className="-left-[16vmin] bottom-[-16vmin] z-[1] h-[62vmin] w-[62vmin] opacity-40" />
        <div className={center}>
          <span className={kicker}><Sparkles className="h-4 w-4" /> ولسه في أكتر</span>
          <h2 className={h2}>كل اللي تحتاجه..
            <br /><span className="text-[#38BDF8]">في مكان واحد</span>
          </h2>
          <div className="grid w-full max-w-4xl grid-cols-2 gap-[clamp(.55rem,1.8vmin,1rem)] lg:grid-cols-4">
            {[
              { icon: Play, t: 'إعادة الحصة', d: 'ارجع لأي شرح فاتك قبل الامتحان.' },
              { icon: Sigma, t: 'اسأل سيجما (Σ)', d: 'واقف في مسألة؟ اسأل ويجيلك الشرح على طول.' },
              { icon: Target, t: 'مهام وتحديات', d: 'مهمة كل يوم تخليك دايمًا في اللعبة.' },
              { icon: BarChart3, t: 'تقارير تقدمك', d: 'شوف مستواك بيطلع إزاي، وولي أمرك مطمّن.' }
            ].map((f, i) => (
              <div key={f.t} {...rise(4, i * 100)} className={`ns-glass rounded-3xl p-[clamp(.85rem,2.6vmin,1.4rem)] text-right ${rise(4, i * 100).className ?? ''}`} style={rise(4, i * 100).style}>
                <f.icon className="mb-2 h-6 w-6 text-[#38BDF8]" />
                <h3 className="text-[clamp(.98rem,2.7vmin,1.2rem)] font-black">{f.t}</h3>
                <p className="mt-1 text-[clamp(.85rem,2.3vmin,1rem)] font-semibold leading-relaxed text-[#A8B6D8]">{f.d}</p>
              </div>
            ))}
          </div>
          <p className={`${sub} ns-hide-short hidden sm:block`}>من أول ما تدخل لحد ما تقفل المادة، كل خطوة محسوبة وكل مجهود بيبان.</p>
        </div>
      </section>

      {/* ============ Scene 5 — Final CTA + room code ============ */}
      <section style={sceneStyle(5)} className={shell} aria-hidden={scene !== 5}>
        <Bg src="/scene-portal.webp" pos="center 45%" dim="from-[#050A18]/70 via-[#050A18]/42 to-[#050A18]/92" />
        <Orbits className="left-1/2 top-1/2 z-[1] h-[min(105vmin,780px)] w-[min(105vmin,780px)] -translate-x-1/2 -translate-y-1/2 opacity-55" />
        <Chip className="right-[7%] top-[24%] hidden md:flex" depth={36}>{liveBadge}</Chip>
        <Chip className="left-[7%] bottom-[28%] hidden md:flex" depth={44} delay=".6s"><Trophy className="h-4 w-4 text-[#FBBF24]" /> مكانك في الترتيب مستنيك</Chip>
        <div className={center}>
          <span className={kicker}><Rocket className="h-4 w-4" /> آخر محطة.. أول خطوة</span>
          <h2 className={h2}>جاهز تدخل
            <br /><span className="bg-gradient-to-l from-[#38BDF8] to-[#FBBF24] bg-clip-text text-transparent">المدار يا بطل؟</span>
          </h2>
          <p className={sub}>اعمل حسابك في دقيقة وادخل أول حصة لايف، أو لو المستر بعتلك كود، دخّله وانت جوه على طول.</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {user ? (
              <HashLink to={dashRoute} className={primaryCta}><Rocket className="h-5 w-5" /> {dashLabel}</HashLink>
            ) : (
              <>
                <HashLink to="/auth/register" className={primaryCta}><Rocket className="h-5 w-5" /> اعمل حسابك وابدأ</HashLink>
                <HashLink to="/auth" className={ghostCta}>عندي حساب، دخّلني</HashLink>
              </>
            )}
          </div>
          <form onSubmit={joinRoom} className="ns-glass flex w-full max-w-md items-center gap-2 rounded-full p-2" data-no-swipe>
            <label htmlFor="ns-room-code" className="sr-only">كود الحصة</label>
            <input
              id="ns-room-code" ref={roomInputRef} value={roomCode}
              onChange={(e) => { setRoomCode(e.target.value); setCodeError(''); }}
              placeholder="كود الحصة من المستر"
              autoComplete="off" dir="ltr"
              className="min-w-0 flex-1 bg-transparent px-4 py-2 text-center text-base font-bold tracking-widest text-[#F4F7FF] placeholder:tracking-normal placeholder:text-[#7286B3] focus:outline-none"
            />
            <button type="submit" className={`shrink-0 rounded-full bg-gradient-to-l from-[#2E7CF6] to-[#38BDF8] px-6 py-2.5 font-black text-[#04122B] transition hover:-translate-y-0.5 ${focusRing}`}>ادخل</button>
          </form>
          {codeError && <p role="alert" className="-mt-1 text-sm font-bold text-[#FDA4AF]">{codeError}</p>}
          <HashLink to="/room/local" className={`text-sm font-bold text-[#A8B6D8] underline-offset-4 transition hover:text-[#7DD3FC] hover:underline ${focusRing} rounded-full px-3 py-1.5`}>
            عايز تجرّب السبورة الأول من غير حساب؟
          </HashLink>
        </div>
      </section>

      {/* Scroll hint: scene 0 only, hides after first scroll/scene change */}
      {scene === 0 && !hintDismissed && (
        <button type="button" onClick={next} aria-label="اسكرول عشان تدخل"
          className={`absolute bottom-[4.6rem] left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-[#050A18]/45 px-4 py-1.5 text-xs font-bold text-white/70 backdrop-blur transition hover:text-[#7DD3FC] ${focusRing}`}>
          اسكرول عشان تدخل <ChevronDown className="ns-home-hint h-4 w-4" />
        </button>
      )}

      {/* Scene dots + arrows (floating, not a footer) */}
      <nav aria-label="محطات الصفحة" className="absolute inset-x-0 bottom-0 z-40 flex items-center justify-center gap-2 pb-3 opacity-35 transition-opacity duration-300 hover:opacity-90">
        <button type="button" onClick={prev} disabled={scene === 0} aria-label="المحطة اللي قبلها"
          className={`ns-glass flex h-7 w-7 items-center justify-center rounded-full transition enabled:hover:border-[#38BDF8] disabled:opacity-35 ${focusRing}`}>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <div className="flex items-center gap-2">
          {SCENES.map((s, i) => (
            <button key={s.id} type="button" onClick={() => goTo(i, true)} aria-label={`روح لمحطة ${s.label}`} aria-current={scene === i ? 'true' : undefined}
              className={`h-1.5 rounded-full transition-all duration-500 ${scene === i ? 'w-5 bg-gradient-to-l from-[#38BDF8] to-[#FBBF24]' : 'w-1.5 bg-white/30 hover:bg-white/60'} ${focusRing}`} />
          ))}
        </div>
        <button type="button" onClick={next} disabled={scene === COUNT - 1} aria-label="المحطة اللي بعدها"
          className={`ns-glass flex h-7 w-7 items-center justify-center rounded-full transition enabled:hover:border-[#38BDF8] disabled:opacity-35 ${focusRing}`}>
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
      </nav>
      <span className="absolute bottom-11 left-1/2 z-30 -translate-x-1/2 text-[10px] font-medium tracking-wide text-white/35" aria-live="polite">
        {SCENES[scene].label} · <span dir="ltr">{scene + 1} / {COUNT}</span>
      </span>
    </div>
  );
};

export default HomePage;
