import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { HashLink } from '../router';
import { useAuth } from '../state/auth';
import './home.css';
import { HOME_ISLANDS } from './home-assets';
import { BrandLogo } from '../components/BrandLogo';

/*
 * Nagy Space homepage — user-approved layered island journey (2027-01-02).
 * Code background + interactive starfield (pointer/touch repulsion,
 * constellation lines, dual parallax), 3 fog depth layers, cutout islands
 * with gentle 6-8px float, SVG orbit path, scroll camera:
 * overview -> whiteboard -> live (amphitheater) -> Sigma -> poll -> points -> portal ->
 * full composition. No header/footer. CTAs wire to real auth routes;
 * signed-in users go straight to their dashboard.
 */

/* Camera stations follow the dashed path order in the composition:
   whiteboard -> amphitheater (live) -> Sigma -> poll -> points -> portal. */
/* Desired zoom per station. Overview is 0.9 so the full composition
   (including the islands' bottoms / footer of the scene) stays visible.
   Close-ups are gentler than before: the 864x1152 island PNGs are tall,
   so 2.85x cropped them top/bottom. FIT below caps zoom per viewport. */
const K: Array<[number, number, number]> = [
  [50, 50, 0.9], [20, 71, 1.55], [63, 77, 1.6], [84, 60, 2.35],
  [64.7, 46.5, 2.45], [40.7, 48.7, 2.45], [29.2, 34, 2.9], [50, 50, 0.9]
];
/* Fraction of the world that must stay visible at each station
   [width, height] = island size + margin, so no station crops its island
   on any aspect ratio. */
const FIT: Array<[number, number]> = [
  [1.06, 1.06], [0.30, 0.68], [0.29, 0.64], [0.21, 0.45],
  [0.205, 0.44], [0.205, 0.44], [0.17, 0.37], [1.06, 1.06]
];
/* Path starts at the observatory island's exact centre: island left 7.5% +
   width/2 (12.5%) = 20; top 41.37% + height/2 (29.63% of world height,
   864x1152 PNG aspect) = 71% -> 39.95 in the 56.25-tall viewBox. */
const ORBIT_D = 'M20,39.95 C34,45.5 52,46 64,44 C76,42 84,38 84,34 C84,28.5 75,24.2 64.7,25.1 C54,26 44,28 40,28 C34,28 29,24 29,20';

interface Isl {
  src: string; left: string; top: string; width: string;
  cls: string; amp: string; dur: string; delay: string;
  /* Camera station this island belongs to (click -> that station).
     Undefined = decorative only (planet/moon), never clickable. */
  station?: number; label: string;
}
const MID_ISLANDS: Isl[] = [
  { src: HOME_ISLANDS.planet, left: '3.5%', top: '11.9%', width: '16.74%', cls: 'ns-drift', amp: '4px', dur: '18s', delay: '0s', label: 'الكوكب' },
  { src: HOME_ISLANDS.moon, left: '22.02%', top: '6.88%', width: '4.09%', cls: 'ns-drift', amp: '3px', dur: '16s', delay: '-4s', label: 'القمر' },
  { src: HOME_ISLANDS.portal, left: '22.92%', top: '18%', width: '12.5%', cls: 'ns-float', amp: '7px', dur: '9s', delay: '0s', station: 6, label: 'البوابة' },
  { src: HOME_ISLANDS.points, left: '32.91%', top: '30.33%', width: '15.5%', cls: 'ns-float', amp: '6px', dur: '10s', delay: '-2s', station: 5, label: 'النقاط' },
  { src: HOME_ISLANDS.poll, left: '56.94%', top: '28.23%', width: '15.5%', cls: 'ns-float', amp: '7px', dur: '9s', delay: '-1s', station: 4, label: 'التصويت' },
  { src: HOME_ISLANDS.sigma, left: '76.26%', top: '41.14%', width: '16%', cls: 'ns-sigma', amp: '8px', dur: '7s', delay: '-3s', station: 3, label: 'سيجما' }
];
const FRONT_ISLANDS: Isl[] = [
  { src: HOME_ISLANDS.observatory, left: '7.5%', top: '41.37%', width: '25%', cls: 'ns-float', amp: '6px', dur: '11s', delay: '-1.5s', station: 1, label: 'السبورة' },
  { src: HOME_ISLANDS.amphitheater, left: '50.75%', top: '51.56%', width: '24%', cls: 'ns-float', amp: '6px', dur: '7s', delay: '-2.5s', station: 2, label: 'اللايف' }
];

const Island: React.FC<{ isl: Isl }> = ({ isl }) => (
  <div
    className={isl.station === undefined ? 'ns-isl ns-decor' : 'ns-isl'}
    data-station={isl.station}
    data-src={isl.src}
    role={isl.station === undefined ? undefined : 'button'}
    tabIndex={isl.station === undefined ? undefined : 0}
    aria-hidden={isl.station === undefined || undefined}
    aria-label={isl.station === undefined ? undefined : `جزيرة ${isl.label} — اضغط للانتقال لمحطتها`}
    title={isl.station === undefined ? undefined : `محطة ${isl.label}`}
    style={{ left: isl.left, top: isl.top, width: isl.width }}
  >
    <div className="ns-shadow" />
    <div
      className={`ns-floatwrap ${isl.cls}`}
      style={{ '--amp': isl.amp, animationDuration: isl.dur, animationDelay: isl.delay } as React.CSSProperties}
    >
      <img alt="" draggable={false} src={isl.src} decoding="async" loading="eager" />
    </div>
  </div>
);

const Fog: React.FC<{ style: React.CSSProperties }> = ({ style }) => (
  <div className="ns-fog" style={style} />
);

export const HomePage: React.FC = () => {
  const { user, profile } = useAuth();
  const rootRef = useRef<HTMLDivElement>(null);

  const dashRoute = profile?.account_status && profile.account_status !== 'approved'
    ? '/pending'
    : profile?.role === 'admin' ? '/admin' : profile?.role === 'teacher' ? '/teacher' : '/student';
  const dashLabel = profile?.account_status && profile.account_status !== 'approved'
    ? 'حالة حسابي'
    : profile?.role === 'teacher' ? 'افتح مساحتك' : profile?.role === 'admin' ? 'دخول الإدارة' : 'افتح مساحتي';

  /* Reload / first entry always starts at the hero overview, never at a
     browser-restored mid-journey scroll position. */
  useLayoutEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const world = root.querySelector<HTMLElement>('#ns-world')!;
    const fill = root.querySelector<HTMLElement>('#ns-fill')!;
    const hint = root.querySelector<HTMLElement>('#ns-hint')!;
    const caps = Array.from(root.querySelectorAll<HTMLElement>('.ns-cap'));
    const dots = Array.from(root.querySelectorAll<HTMLElement>('.ns-dot'));
    const layers = Array.from(root.querySelectorAll<HTMLElement>('.ns-layer'));
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

    function render() {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const p = clamp(window.scrollY / Math.max(1, max), 0, 1) * (K.length - 1);
      const i = Math.min(Math.floor(p), K.length - 2);
      const t = ease(p - i);
      const a = K[i];
      const b = K[i + 1];
      const x = a[0] + (b[0] - a[0]) * t;
      const y = a[1] + (b[1] - a[1]) * t;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const AR = 16 / 9;
      /* Contain-fit world: overview/final show the FULL composition. */
      const W = Math.min(vw, vh * AR);
      const H = W / AR;
      world.style.width = W + 'px';
      world.style.height = H + 'px';
      let s = a[2] + (b[2] - a[2]) * t;
      /* Cap zoom so the station's island always fits (no cropping),
         whatever the viewport aspect. Interpolated need = smooth cap. */
      const needW = FIT[i][0] + (FIT[i + 1][0] - FIT[i][0]) * t;
      const needH = FIT[i][1] + (FIT[i + 1][1] - FIT[i][1]) * t;
      const sFit = Math.min(vw / (W * needW), vh / (H * needH));
      s = Math.min(s, sFit);
      const portrait = vw < vh;
      const zoomF = clamp(s - 1, 0, 1);
      /* Overview (s<1) shifts up a little so the scene footer / island
         bottoms stay inside the viewport. */
      world.style.top = (portrait ? 0.36 + 0.06 * zoomF : 0.5 - Math.max(0, 1 - s) * 0.35) * vh + 'px';
      const mx = Math.max(0, (s * W - vw) / 2);
      const my = Math.max(0, (s * H - vh) / 2);
      const cx = clamp(((50 - x) / 100) * W * s, -mx, mx);
      /* Vertical clamp is relaxed: front islands extend to/below the world
         bottom, so the camera may look past it instead of cropping them. */
      const cy = clamp(((50 - y) / 100) * H * s, -(my + vh * 0.2), my + vh * 0.2);
      world.style.transform = `translate(-50%,-50%) translate(${cx}px,${cy}px) scale(${s})`;
      fill.style.height = (p / (K.length - 1)) * 100 + '%';
      const cur = Math.round(p);
      caps.forEach((c, j) => c.classList.toggle('on', j === cur));
      dots.forEach((d, j) => d.classList.toggle('on', j <= cur));
      hint.style.opacity = p > 0.15 ? '0' : '0.85';
    }

    let ticking = false;
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(() => { ticking = false; render(); });
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });

    /* Snap stations: ONE scroll gesture = ONE station, however large or
       momentum-driven. A gesture is a burst of wheel events with <240ms
       gaps; it may fire at most once, and only after a quiet gap can the
       next gesture fire. Touch is handled manually (native scroll and its
       momentum are prevented), keyboard repeats are ignored. The intended
       station is tracked explicitly, never derived from mid-animation
       scrollY (which used to skip stations). */
    const stage = root.querySelector<HTMLElement>('#ns-stage')!;
    const stationY = (i: number) => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      return (clamp(i, 0, K.length - 1) / (K.length - 1)) * max;
    };
    let station = 0;
    let animating = false;
    let animRaf = 0;
    const goToStation = (i: number) => {
      station = clamp(i, 0, K.length - 1);
      const target = stationY(station);
      if (reduced) { window.scrollTo(0, target); render(); return; }
      cancelAnimationFrame(animRaf);
      animating = true;
      stage.classList.add('ns-moving');
      const from = window.scrollY;
      const dist = target - from;
      const dur = 950;
      const t0 = performance.now();
      const step = (now: number) => {
        const t = clamp((now - t0) / dur, 0, 1);
        window.scrollTo(0, from + dist * ease(t));
        if (t < 1) animRaf = requestAnimationFrame(step);
        else { animating = false; stage.classList.remove('ns-moving'); render(); }
      };
      animRaf = requestAnimationFrame(step);
    };
    const stepStation = (dir: number) => {
      if (animating) return;
      const next = clamp(station + dir, 0, K.length - 1);
      if (next !== station) goToStation(next);
    };
    let lastWheelAt = 0;
    let wheelAccum = 0;
    let wheelFired = false;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; /* pinch-zoom gesture: leave it alone */
      e.preventDefault();
      const now = performance.now();
      if (now - lastWheelAt > 240) { wheelAccum = 0; wheelFired = false; }
      lastWheelAt = now;
      if (wheelFired) return; /* momentum tail of the same gesture */
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
      wheelAccum += e.deltaY * unit;
      if (Math.abs(wheelAccum) < 24) return;
      wheelFired = true; /* fires once, even if blocked by the animation */
      stepStation(wheelAccum > 0 ? 1 : -1);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    let touchY: number | null = null;
    let touchFired = false;
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? null;
      touchFired = false;
    };
    const onTouchMoveSnap = (e: TouchEvent) => {
      if (touchY === null) return;
      e.preventDefault(); /* no native scroll / momentum to fight the snap */
      if (touchFired) return;
      const dy = touchY - (e.touches[0]?.clientY ?? touchY);
      if (Math.abs(dy) < 42) return;
      touchFired = true;
      stepStation(dy > 0 ? 1 : -1);
    };
    const onTouchEnd = () => { touchY = null; };
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMoveSnap, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && tgt.closest('a,button,input,textarea,select,[contenteditable]')) return;
      if (['ArrowDown', 'PageDown'].includes(e.key) || (e.key === ' ' && !(tgt && tgt.closest('.ns-isl')))) {
        e.preventDefault(); stepStation(1);
      } else if (['ArrowUp', 'PageUp'].includes(e.key)) {
        e.preventDefault(); stepStation(-1);
      } else if (e.key === 'Home') { e.preventDefault(); goToStation(0); }
      else if (e.key === 'End') { e.preventDefault(); goToStation(K.length - 1); }
    };
    window.addEventListener('keydown', onKey);

    /* Preload every island image and build a small alpha map per image.
       Islands fade in together once decoded (no pop-in), and the alpha
       maps give pixel-tight hitboxes: clicks on transparent sky do
       nothing, clicks land on the island actually under the pointer. */
    const islandEls = Array.from(root.querySelectorAll<HTMLElement>('.ns-isl[data-station]'));
    const alphaMaps = new Map<string, { w: number; h: number; data: Uint8ClampedArray }>();
    let readyShown = false;
    const showReady = () => {
      if (readyShown) return;
      readyShown = true;
      root.classList.add('ns-ready');
    };
    const readyTimer = window.setTimeout(showReady, 2200);
    const preloads = Object.values(HOME_ISLANDS).map((src) => new Promise<void>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, 216 / img.naturalWidth);
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const h = Math.max(1, Math.round(img.naturalHeight * scale));
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          const cctx = c.getContext('2d', { willReadFrequently: true });
          if (cctx) {
            cctx.drawImage(img, 0, 0, w, h);
            alphaMaps.set(src, { w, h, data: cctx.getImageData(0, 0, w, h).data });
          }
        } catch { /* alpha map is an enhancement; rect fallback below */ }
        resolve();
      };
      img.onerror = () => resolve();
      img.src = src;
      if (img.decode) img.decode().catch(() => undefined);
    }));
    Promise.all(preloads).then(() => { window.clearTimeout(readyTimer); showReady(); });

    const islandAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
      /* Front layer is later in the DOM, so test in reverse paint order. */
      for (let n = islandEls.length - 1; n >= 0; n--) {
        const el = islandEls[n];
        const img = el.querySelector('img');
        const r = (img || el).getBoundingClientRect();
        if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) continue;
        const map = alphaMaps.get(el.dataset.src || '');
        if (!map) return el; /* not loaded yet: rectangle fallback */
        const px = clamp(Math.floor(((clientX - r.left) / r.width) * map.w), 0, map.w - 1);
        const py = clamp(Math.floor(((clientY - r.top) / r.height) * map.h), 0, map.h - 1);
        if (map.data[(py * map.w + px) * 4 + 3] > 24) return el;
        /* transparent sky inside this rect: keep looking underneath */
      }
      return null;
    };
    /* Hover glow: only the island actually under the mouse (pixel-tight
       alpha test, so transparent sky inside its rect does not glow)
       gets .ns-hover; every other island stays unlit. Mouse only —
       touch drags should not leave a glow behind. */
    let hovered: HTMLElement | null = null;
    const setHovered = (el: HTMLElement | null) => {
      if (hovered === el) return;
      hovered?.classList.remove('ns-hover');
      hovered = el;
      hovered?.classList.add('ns-hover');
    };
    /* Click an island -> go to THAT island's station. Planet/moon are
       decorative (no data-station) and never clickable. */
    const onStageClick = (e: MouseEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (tgt && tgt.closest('a,button')) return;
      const el = islandAtPoint(e.clientX, e.clientY);
      if (!el) return;
      setHovered(null); /* camera is about to move; don't leave glow behind */
      (document.activeElement as HTMLElement | null)?.blur?.();
      goToStation(parseInt(el.dataset.station || '0', 10));
    };
    stage.addEventListener('click', onStageClick);
    let hoverRaf = 0;
    const onHoverMove = (e: PointerEvent) => {
      if (hoverRaf) return;
      const { clientX, clientY, pointerType } = e;
      hoverRaf = requestAnimationFrame(() => {
        hoverRaf = 0;
        const el = islandAtPoint(clientX, clientY);
        stage.style.cursor = el ? 'pointer' : '';
        setHovered(pointerType === 'mouse' ? el : null);
      });
    };
    const onHoverLeave = () => { setHovered(null); stage.style.cursor = ''; };
    stage.addEventListener('pointermove', onHoverMove, { passive: true });
    stage.addEventListener('pointerleave', onHoverLeave);
    const onIslandKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget as HTMLElement;
      goToStation(parseInt(el.dataset.station || '0', 10));
    };
    islandEls.forEach((el) => el.addEventListener('keydown', onIslandKey));
    window.addEventListener('resize', render);
    render();

    /* Interactive starfield: 3 depth layers, pointer/touch repulsion
       (R=165, accumulative force 1.9/frame, decay 0.91), constellation
       lines within 135px, brightness/radius boost, star + layer parallax. */
    const cv = root.querySelector<HTMLCanvasElement>('#ns-stars')!;
    const ctx = cv.getContext('2d')!;
    interface Star { x: number; y: number; z: number; r: number; ph: number; spd: number; ox: number; oy: number; lime: boolean }
    let stars: Star[] = [];
    let SW = 0;
    let SH = 0;
    const pointer = { x: -9999, y: -9999, on: false };
    let targetPx = 0;
    let targetPy = 0;
    let px = 0;
    let py = 0;

    function sizeStars() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      SW = window.innerWidth;
      SH = window.innerHeight;
      cv.width = Math.round(SW * dpr);
      cv.height = Math.round(SH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = reduced ? 85 : clamp(Math.round((SW * SH) / 6800), 140, 220);
      stars = Array.from({ length: count }, () => {
        const tier = Math.random();
        const depth = tier < 0.45 ? 0.3 : tier < 0.8 ? 0.65 : 1.0;
        return {
          x: Math.random() * SW, y: Math.random() * SH, z: depth,
          r: depth * 1.15 + 0.35 + Math.random() * 0.45,
          ph: Math.random() * Math.PI * 2, spd: 0.9 + Math.random() * 1.4,
          ox: 0, oy: 0, lime: Math.random() < 0.06
        };
      });
    }
    function setPointer(x: number, y: number) {
      pointer.x = x;
      pointer.y = y;
      pointer.on = true;
      if (!reduced) {
        targetPx = (x / window.innerWidth - 0.5) * 2;
        targetPy = (y / window.innerHeight - 0.5) * 2;
      }
    }
    const onPointerMove = (e: PointerEvent) => setPointer(e.clientX, e.clientY);
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) setPointer(t.clientX, t.clientY);
    };
    const clearPointer = () => { pointer.on = false; targetPx = 0; targetPy = 0; };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerMove, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('pointerleave', clearPointer);
    document.addEventListener('mouseleave', clearPointer);
    sizeStars();
    window.addEventListener('resize', sizeStars);

    let raf = 0;
    const tick = (ts: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      const t = (ts || 0) * 0.001;
      px += (targetPx - px) * 0.055;
      py += (targetPy - py) * 0.055;
      const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const scrollShift = clamp(window.scrollY / maxS, 0, 1) - 0.5;
      if (!reduced) {
        for (const L of layers) {
          const d = parseFloat(L.dataset.depth || '0') || 0;
          const sc = parseFloat(L.dataset.scroll || '0') || 0;
          L.style.transform = `translate3d(${(-px * d).toFixed(2)}px,${(-py * d * 0.65 + scrollShift * sc).toFixed(2)}px,0)`;
        }
      }
      ctx.clearRect(0, 0, SW, SH);
      const near: Array<[number, number, number]> = [];
      for (const st of stars) {
        const tw = reduced ? 0.85 : 0.58 + 0.42 * Math.sin(t * st.spd + st.ph);
        const bx = st.x - px * 16 * st.z;
        const by = st.y - py * 10 * st.z;
        let boost = 0;
        if (pointer.on) {
          const dx = bx - pointer.x;
          const dy = by - pointer.y;
          const dist = Math.hypot(dx, dy);
          const R = 165;
          if (dist < R) {
            const f = 1 - dist / R;
            boost = f;
            st.ox += (dx / (dist || 1)) * f * 1.9;
            st.oy += (dy / (dist || 1)) * f * 1.9;
            if (dist < 135) near.push([bx + st.ox, by + st.oy, f]);
          }
        }
        st.ox *= 0.91;
        st.oy *= 0.91;
        const alpha = clamp((0.28 + 0.72 * st.z) * tw + boost * 0.75, 0, 1);
        ctx.beginPath();
        ctx.arc(bx + st.ox, by + st.oy, st.r * (1 + boost * 0.95), 0, Math.PI * 2);
        if (st.lime && boost > 0.2) ctx.fillStyle = `rgba(163,230,53,${alpha.toFixed(3)})`;
        else if (boost > 0.2) ctx.fillStyle = `rgba(190,245,255,${alpha.toFixed(3)})`;
        else ctx.fillStyle = `rgba(210,234,255,${alpha.toFixed(3)})`;
        ctx.fill();
      }
      if (pointer.on && near.length > 0) {
        ctx.lineWidth = 0.85;
        for (const [x, y, f] of near) {
          ctx.beginPath();
          ctx.moveTo(pointer.x, pointer.y);
          ctx.lineTo(x, y);
          ctx.strokeStyle = `rgba(34,211,238,${(f * 0.36).toFixed(3)})`;
          ctx.stroke();
        }
      }
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(animRaf);
      window.clearTimeout(readyTimer);
      cancelAnimationFrame(hoverRaf);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMoveSnap);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('keydown', onKey);
      stage.removeEventListener('click', onStageClick);
      stage.removeEventListener('pointermove', onHoverMove);
      stage.removeEventListener('pointerleave', onHoverLeave);
      setHovered(null);
      islandEls.forEach((el) => el.removeEventListener('keydown', onIslandKey));
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', render);
      window.removeEventListener('resize', sizeStars);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('pointerleave', clearPointer);
      document.removeEventListener('mouseleave', clearPointer);
    };
  }, []);

  const ctaRow = (primaryLabel: string) => (
    <div className="ns-cta-row">
      {user ? (
        <HashLink to={dashRoute} className="ns-cta">{dashLabel}</HashLink>
      ) : (
        <>
          <HashLink to="/auth/register" className="ns-cta">{primaryLabel}</HashLink>
          <HashLink to="/auth/login" className="ns-cta ns-cta-ghost">عندي حساب — دخول</HashLink>
        </>
      )}
    </div>
  );

  return (
    <div ref={rootRef} className="ns-home" dir="rtl">
      <div id="ns-track">
        <div id="ns-stage">
          <canvas id="ns-stars" aria-hidden="true" />
          <div id="ns-world">
            <div className="ns-layer" data-depth="5" data-scroll="-12">
              <Fog style={{ left: '-10%', top: '52%', width: '75%', height: '34%', background: 'radial-gradient(ellipse,rgba(45,140,150,.26),transparent 70%)', animationDuration: '17s' }} />
              <Fog style={{ left: '38%', top: '66%', width: '72%', height: '36%', background: 'radial-gradient(ellipse,rgba(35,120,140,.30),transparent 70%)', animationDuration: '21s', animationDelay: '-6s' }} />
              <Fog style={{ left: '8%', top: '8%', width: '55%', height: '26%', background: 'radial-gradient(ellipse,rgba(40,90,140,.20),transparent 70%)', animationDuration: '25s', animationDelay: '-11s' }} />
            </div>
            <svg id="ns-orbit" viewBox="0 0 100 56.25" preserveAspectRatio="none" aria-hidden="true">
              <path id="ns-orbitPath" d={ORBIT_D} />
              <circle r=".55" fill="#a3e635">
                <animateMotion dur="24s" repeatCount="indefinite" path={ORBIT_D} />
              </circle>
            </svg>
            <div className="ns-layer" data-depth="9" data-scroll="0">
              {MID_ISLANDS.map((isl) => <Island key={isl.src} isl={isl} />)}
            </div>
            <div className="ns-layer" data-depth="14" data-scroll="14">
              <Fog style={{ left: '-4%', top: '62%', width: '58%', height: '26%', background: 'radial-gradient(ellipse,rgba(70,170,180,.20),transparent 70%)', animationDuration: '14s', animationDelay: '-3s' }} />
              <Fog style={{ left: '48%', top: '70%', width: '60%', height: '26%', background: 'radial-gradient(ellipse,rgba(70,170,180,.18),transparent 70%)', animationDuration: '16s', animationDelay: '-8s' }} />
            </div>
            <div className="ns-layer" data-depth="16" data-scroll="6">
              {FRONT_ISLANDS.map((isl) => <Island key={isl.src} isl={isl} />)}
            </div>
            <div className="ns-layer" data-depth="24" data-scroll="28">
              <Fog style={{ left: '-8%', top: '80%', width: '66%', height: '28%', background: 'radial-gradient(ellipse,rgba(90,190,195,.16),transparent 70%)', animationDuration: '12s', animationDelay: '-2s' }} />
              <Fog style={{ left: '44%', top: '84%', width: '68%', height: '28%', background: 'radial-gradient(ellipse,rgba(90,190,195,.15),transparent 70%)', animationDuration: '15s', animationDelay: '-7s' }} />
              <Fog style={{ left: '22%', top: '30%', width: '42%', height: '18%', background: 'radial-gradient(ellipse,rgba(90,190,195,.09),transparent 70%)', animationDuration: '19s', animationDelay: '-5s' }} />
            </div>
          </div>
          <div id="ns-vignette" />
          <div className="ns-topbar">
            <HashLink to="/" className="ns-top-logo" aria-label="Nagy-Space"><BrandLogo size="sm" /></HashLink>
            <HashLink to={user ? dashRoute : '/auth/login'} className="ns-top-login">{user ? dashLabel : 'تسجيل دخول'}</HashLink>
          </div>
          <div id="ns-rail" aria-hidden="true">
            <div id="ns-fill" />
            {K.map((_, i) => (
              <div key={i} className="ns-dot" style={{ top: `${(i / (K.length - 1)) * 100}%` }} />
            ))}
          </div>
          <div className="ns-cap ns-cap-top on">
            <h1>حصتك مش محاضرة… دي رحلة</h1>
            <p>اسكرول وخلي الكاميرا تمشي بيك على مسار الرحلة، محطة محطة.</p>
          </div>
          <div className="ns-cap">
            <div className="kick">المحطة 1 · السبورة</div>
            <h2>السبورة بتسمعك</h2>
            <p>ارسم وشارك على سبورة تفاعلية، مش بتتفرج عليها من بعيد.</p>
          </div>
          <div className="ns-cap">
            <div className="kick">المحطة 2 · اللايف</div>
            <h2>صوتك بيتحسب</h2>
            <p>حصة لايف حقيقية: ارفع إيدك، اتكلم، وشارك لحظة بلحظة.</p>
          </div>
          <div className="ns-cap">
            <div className="kick">المحطة 3 · سيجما Σ</div>
            <h2>علقت في حتة؟ سيجما صاحي معاك</h2>
            <p>مساعد ذكي يجاوبك ويفهّمك في أي وقت.</p>
          </div>
          <div className="ns-cap">
            <div className="kick">المحطة 4 · التصويت</div>
            <h2>إجابتك ليها تمن</h2>
            <p>جاوب في التصويت وشوف نتيجتك بتتحرك قدامك فورًا.</p>
          </div>
          <div className="ns-cap">
            <div className="kick">المحطة 5 · النقاط</div>
            <h2>كل إجابة بتقرّبك من القمة</h2>
            <p>نقاط ومستويات من شرارة البداية لحد سيجما الأعظم Σ.</p>
          </div>
          <div className="ns-cap">
            <div className="kick">المحطة الأخيرة · البوابة</div>
            <h2>جاهز تدخل المدار؟</h2>
            <p>ادخل بحسابك أو كود مجموعتك وابدأ الرحلة.</p>
            {ctaRow('ادخل بحسابك أو كودك')}
          </div>
          <div className="ns-cap ns-cap-top">
            <h2>دي رحلتك كلها في صورة واحدة</h2>
            <p>سبورة، لايف، سيجما، تصويت، نقاط… وبوابة واحدة للدخول.</p>
            {ctaRow('ابدأ رحلتك')}
          </div>
          <div id="ns-hint">اسكرول واحد = محطة واحدة · أو اضغط على أي جزيرة عشان تروح لمحطتها ↓</div>
        </div>
      </div>
    </div>
  );
};

export default HomePage;
