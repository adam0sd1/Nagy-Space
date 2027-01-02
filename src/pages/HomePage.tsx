import React, { useEffect, useRef } from 'react';
import { HashLink } from '../router';
import { useAuth } from '../state/auth';
import './home.css';
import { HOME_ISLANDS } from './home-assets';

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
const K: Array<[number, number, number]> = [
  [50, 50, 1], [20, 71, 2.85], [64, 79, 2.85], [84, 60, 2.85],
  [64.7, 44.7, 3.05], [40, 50, 3.05], [29, 36, 3.05], [50, 50, 1]
];
/* Path starts at the observatory island's exact centre: island left 7.5% +
   width/2 (12.5%) = 20; top 41.37% + height/2 (29.63% of world height,
   864x1152 PNG aspect) = 71% -> 39.95 in the 56.25-tall viewBox. */
const ORBIT_D = 'M20,39.95 C34,45.5 52,46 64,44 C76,42 84,38 84,34 C84,28.5 75,24.2 64.7,25.1 C54,26 44,28 40,28 C34,28 29,24 29,20';

interface Isl {
  src: string; left: string; top: string; width: string;
  cls: string; amp: string; dur: string; delay: string;
  /* Camera station this island belongs to (click -> next station). */
  station: number; label: string;
}
const MID_ISLANDS: Isl[] = [
  { src: HOME_ISLANDS.planet, left: '3.5%', top: '11.9%', width: '16.74%', cls: 'ns-drift', amp: '4px', dur: '18s', delay: '0s', station: 0, label: 'الكوكب' },
  { src: HOME_ISLANDS.moon, left: '22.02%', top: '6.88%', width: '4.09%', cls: 'ns-drift', amp: '3px', dur: '16s', delay: '-4s', station: 0, label: 'القمر' },
  { src: HOME_ISLANDS.portal, left: '22.92%', top: '18%', width: '12.5%', cls: 'ns-portal', amp: '7px', dur: '9s', delay: '0s', station: 6, label: 'البوابة' },
  { src: HOME_ISLANDS.points, left: '32.91%', top: '30.33%', width: '15.5%', cls: 'ns-float', amp: '6px', dur: '10s', delay: '-2s', station: 5, label: 'النقاط' },
  { src: HOME_ISLANDS.poll, left: '56.94%', top: '28.23%', width: '15.5%', cls: 'ns-crystal', amp: '7px', dur: '9s', delay: '-1s', station: 4, label: 'التصويت' },
  { src: HOME_ISLANDS.sigma, left: '76.26%', top: '41.14%', width: '16%', cls: 'ns-sigma', amp: '8px', dur: '7s', delay: '-3s', station: 3, label: 'سيجما' }
];
const FRONT_ISLANDS: Isl[] = [
  { src: HOME_ISLANDS.observatory, left: '7.5%', top: '41.37%', width: '25%', cls: 'ns-float', amp: '6px', dur: '11s', delay: '-1.5s', station: 1, label: 'السبورة' },
  { src: HOME_ISLANDS.amphitheater, left: '50.75%', top: '51.56%', width: '24%', cls: 'ns-float', amp: '6px', dur: '7s', delay: '-2.5s', station: 2, label: 'اللايف' }
];

const Island: React.FC<{ isl: Isl }> = ({ isl }) => (
  <div
    className="ns-isl"
    data-station={isl.station}
    role="button"
    tabIndex={0}
    aria-label={`جزيرة ${isl.label} — اضغط للانتقال للمحطة اللي بعدها`}
    title="اضغط للانتقال للمحطة اللي بعدها"
    style={{ left: isl.left, top: isl.top, width: isl.width }}
  >
    <div className="ns-shadow" />
    <div
      className={`ns-floatwrap ${isl.cls}`}
      style={{ '--amp': isl.amp, animationDuration: isl.dur, animationDelay: isl.delay } as React.CSSProperties}
    >
      <img alt="" draggable={false} src={isl.src} decoding="async" />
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
      if (vw < 640 && s > 1) s = 1 + (s - 1) * 1.9;
      const portrait = vw < vh;
      const zoomF = clamp(s - 1, 0, 1);
      world.style.top = (portrait ? 0.3 + 0.12 * zoomF : 0.5) * vh + 'px';
      const mx = Math.max(0, (s * W - vw) / 2);
      const my = Math.max(0, (s * H - vh) / 2);
      const cx = clamp(((50 - x) / 100) * W * s, -mx, mx);
      const cy = clamp(((50 - y) / 100) * H * s, -my, my);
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

    /* Snap stations: one scroll gesture = one station along the path.
       Wheel/touch/keyboard step to the adjacent fixed point; island click
       goes to the next station; free scroll (scrollbar) settles snapped. */
    const stationY = (i: number) => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      return (clamp(i, 0, K.length - 1) / (K.length - 1)) * max;
    };
    const currentStation = () => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      return clamp(Math.round((window.scrollY / max) * (K.length - 1)), 0, K.length - 1);
    };
    let animating = false;
    let animRaf = 0;
    let lockUntil = 0;
    const goToStation = (i: number) => {
      const target = stationY(i);
      if (reduced) { window.scrollTo(0, target); return; }
      cancelAnimationFrame(animRaf);
      animating = true;
      const from = window.scrollY;
      const dist = target - from;
      const dur = 950;
      const t0 = performance.now();
      lockUntil = t0 + dur + 250;
      const step = (now: number) => {
        const t = clamp((now - t0) / dur, 0, 1);
        window.scrollTo(0, from + dist * ease(t));
        if (t < 1) animRaf = requestAnimationFrame(step);
        else { animating = false; render(); }
      };
      animRaf = requestAnimationFrame(step);
    };
    const stepStation = (dir: number) => {
      const cur = currentStation();
      const next = clamp(cur + dir, 0, K.length - 1);
      if (next !== cur) goToStation(next);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const cur = currentStation();
      const dir = e.deltaY > 0 ? 1 : -1;
      if ((dir > 0 && cur >= K.length - 1) || (dir < 0 && cur <= 0)) return;
      e.preventDefault();
      if (animating || performance.now() < lockUntil || Math.abs(e.deltaY) < 4) return;
      stepStation(dir);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    let touchY: number | null = null;
    const onTouchStart = (e: TouchEvent) => { touchY = e.touches[0]?.clientY ?? null; };
    const onTouchEnd = (e: TouchEvent) => {
      if (touchY === null) return;
      const dy = touchY - (e.changedTouches[0]?.clientY ?? touchY);
      touchY = null;
      if (Math.abs(dy) < 45 || animating) return;
      stepStation(dy > 0 ? 1 : -1);
    };
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    const onKey = (e: KeyboardEvent) => {
      if (['ArrowDown', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); stepStation(1); }
      else if (['ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); stepStation(-1); }
    };
    window.addEventListener('keydown', onKey);
    /* Click any island -> next station after it (wraps to overview). */
    const islandEls = Array.from(root.querySelectorAll<HTMLElement>('.ns-isl'));
    const onIslandClick = (e: Event) => {
      const el = e.currentTarget as HTMLElement;
      const st = parseInt(el.dataset.station || '0', 10);
      const base = Math.max(st, currentStation());
      goToStation(base >= K.length - 1 ? 0 : base + 1);
    };
    const onIslandKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') onIslandClick(e);
    };
    islandEls.forEach((el) => {
      el.addEventListener('click', onIslandClick);
      el.addEventListener('keydown', onIslandKey);
    });
    /* Settle-snap after free scrolling (scrollbar drag etc.). */
    let settleTimer = 0;
    const onScrollSettle = () => {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        if (animating) return;
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const p = (window.scrollY / max) * (K.length - 1);
        if (Math.abs(p - Math.round(p)) > 0.06) goToStation(Math.round(p));
      }, 220);
    };
    window.addEventListener('scroll', onScrollSettle, { passive: true });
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
      window.clearTimeout(settleTimer);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScrollSettle);
      islandEls.forEach((el) => {
        el.removeEventListener('click', onIslandClick);
        el.removeEventListener('keydown', onIslandKey);
      });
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
          <div id="ns-rail" aria-hidden="true">
            <div id="ns-fill" />
            {K.map((_, i) => (
              <div key={i} className="ns-dot" style={{ top: `${(i / (K.length - 1)) * 100}%` }} />
            ))}
          </div>
          <div className="ns-cap ns-cap-top on">
            <div className="kick">Nagy Space</div>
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
            <div className="kick">Nagy Space</div>
            <h2>دي رحلتك كلها في صورة واحدة</h2>
            <p>سبورة، لايف، سيجما، تصويت، نقاط… وبوابة واحدة للدخول.</p>
            {ctaRow('ابدأ رحلتك')}
          </div>
          <div id="ns-hint">اسكرول واحد = محطة واحدة · أو اضغط على أي جزيرة عشان تروح للي بعدها ↓</div>
        </div>
      </div>
    </div>
  );
};

export default HomePage;
