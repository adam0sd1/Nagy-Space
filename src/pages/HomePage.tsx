import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Eraser,
  Flame,
  GraduationCap,
  Orbit,
  PenTool,
  Radio,
  Rocket,
  Sigma,
  Sparkles,
  Swords,
  Trophy,
  Users,
  Video,
  Zap
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { HashLink, navigate } from '../router';
import { useAuth } from '../state/auth';

/*
 * Nagy-Space home — «رحلة البطل في مدار الفيزياء»
 * Scene-based INWARD zoom navigation (no downward page scroll):
 * wheel / arrow keys / swipe / dots / buttons move between full-screen
 * stations; leaving a scene scales it up past the camera (scale + fade +
 * blur) while the next station grows in from depth. Parallax star/orbit
 * layers sit behind the content. prefers-reduced-motion => plain fades.
 */

type PlaygroundOverlay = 'draw' | 'equation' | 'quiz';

interface FloatingReaction {
  id: number;
  emoji: string;
  label: string;
  xPercent: number;
}

const PEN_COLORS = [
  { id: 'azure', hex: '#2E7CF6', label: 'قلم أزرق' },
  { id: 'gold', hex: '#FBBF24', label: 'قلم ذهبي' },
  { id: 'mint', hex: '#34D399', label: 'قلم أخضر' }
] as const;

const STATIONS = [
  { id: 'launch', step: '٠١', label: 'الانطلاق' },
  { id: 'live', step: '٠٢', label: 'الحصة الحية' },
  { id: 'challenge', step: '٠٣', label: 'التحدي واللعب' },
  { id: 'sigma', step: '٠٤', label: 'اسأل Σ والإنجاز' },
  { id: 'start', step: '٠٥', label: 'ابدأ رحلتك' }
] as const;

const SCENE_COUNT = STATIONS.length;
const NAV_COOLDOWN_MS = 950;

/* Deterministic star field (no Math.random => stable between renders). */
const STARS = Array.from({ length: 80 }, (_, i) => ({
  left: (i * 37.31 + 11) % 100,
  top: (i * 53.77 + 7) % 100,
  size: (i % 3) + 1,
  delay: (i % 12) * 0.45,
  cyan: i % 5 === 0
}));

const headingFont: React.CSSProperties = { fontFamily: "'Cairo', sans-serif" };

export const HomePage: React.FC = () => {
  const { user, profile } = useAuth();
  const [roomCode, setRoomCode] = useState('');
  const [codeError, setCodeError] = useState('');

  /* ---------- Scene navigation ---------- */
  const [scene, setScene] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const sceneRef = useRef(0);
  const lastNavRef = useRef(0);
  const wheelAccumRef = useRef(0);
  const containerRef = useRef<HTMLElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const roomInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const goTo = useCallback((next: number, force = false) => {
    const clamped = Math.max(0, Math.min(SCENE_COUNT - 1, next));
    const now = Date.now();
    if (clamped === sceneRef.current) return;
    if (!force && now - lastNavRef.current < NAV_COOLDOWN_MS) return;
    lastNavRef.current = now;
    wheelAccumRef.current = 0;
    sceneRef.current = clamped;
    setScene(clamped);
  }, []);

  const goNext = useCallback(() => goTo(sceneRef.current + 1), [goTo]);
  const goPrev = useCallback(() => goTo(sceneRef.current - 1), [goTo]);

  const jumpToRoomCode = useCallback(() => {
    goTo(SCENE_COUNT - 1, true);
    window.setTimeout(() => roomInputRef.current?.focus({ preventScroll: true }), 650);
  }, [goTo]);

  /* Wheel: native non-passive listener so we can preventDefault page scroll.
     If a scene's inner content can still scroll in that direction (short
     screens), let it scroll first and only change scene at its edge. */
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select')) return;
      const scroller = target?.closest<HTMLElement>('[data-scene-scroll]');
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 4) {
        const atTop = scroller.scrollTop <= 2;
        const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
        if ((e.deltaY > 0 && !atBottom) || (e.deltaY < 0 && !atTop)) return;
      }
      e.preventDefault();
      if (Date.now() - lastNavRef.current < NAV_COOLDOWN_MS) return;
      wheelAccumRef.current += e.deltaY;
      if (wheelAccumRef.current > 42) goNext();
      else if (wheelAccumRef.current < -42) goPrev();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [goNext, goPrev]);

  /* Keyboard: arrows / PageUp-Down / Home / End (RTL: Left = forward). */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowLeft':
        case 'PageDown':
          e.preventDefault();
          goNext();
          break;
        case 'ArrowUp':
        case 'ArrowRight':
        case 'PageUp':
          e.preventDefault();
          goPrev();
          break;
        case 'Home':
          e.preventDefault();
          goTo(0, true);
          break;
        case 'End':
          e.preventDefault();
          goTo(SCENE_COUNT - 1, true);
          break;
        case ' ':
          if (target === document.body || target === containerRef.current) {
            e.preventDefault();
            goNext();
          }
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNext, goPrev, goTo]);

  const handleTouchStart = (e: React.TouchEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('canvas, input, textarea, button, a, [data-no-swipe]')) {
      touchStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dy = start.y - t.clientY;
    const dx = start.x - t.clientX;
    if (Math.abs(dy) > 56 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      if (dy > 0) goNext();
      else goPrev();
    }
  };

  /* Gentle mouse parallax via CSS vars (skipped for reduced motion). */
  const handleMouseMove = (e: React.MouseEvent) => {
    if (reducedMotion || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const py = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    containerRef.current.style.setProperty('--ns-px', px.toFixed(3));
    containerRef.current.style.setProperty('--ns-py', py.toFixed(3));
  };

  /* ---------- Interactive demo (logic preserved, restyled) ---------- */
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const dprRef = useRef(1);
  const starterDrawnRef = useRef(false);
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0].hex);
  const [strokeCount, setStrokeCount] = useState(0);
  const [overlayMode, setOverlayMode] = useState<PlaygroundOverlay>('draw');
  const [xpPoints, setXpPoints] = useState(120);
  const [streakCount, setStreakCount] = useState(3);
  const [quizAnswer, setQuizAnswer] = useState<number | null>(null);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const reactionIdRef = useRef(1);

  const syncCanvasResolution = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    dprRef.current = dpr;
    const nextW = Math.max(1, Math.round(rect.width * dpr));
    const nextH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== nextW || canvas.height !== nextH) {
      const prev = document.createElement('canvas');
      prev.width = canvas.width;
      prev.height = canvas.height;
      const prevCtx = prev.getContext('2d');
      if (prevCtx && canvas.width > 0 && canvas.height > 0) {
        prevCtx.drawImage(canvas, 0, 0);
      }
      canvas.width = nextW;
      canvas.height = nextH;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(dpr, dpr);
        if (prev.width > 0 && prev.height > 0) {
          ctx.drawImage(prev, 0, 0, rect.width, rect.height);
        }
      }
    }
  }, []);

  useEffect(() => {
    window.addEventListener('resize', syncCanvasResolution);
    return () => window.removeEventListener('resize', syncCanvasResolution);
  }, [syncCanvasResolution]);

  /* First time the challenge scene becomes active (scale = 1), size the
     canvas correctly and draw the inviting starter wave once. */
  useEffect(() => {
    if (scene !== 2) return;
    const timer = window.setTimeout(() => {
      syncCanvasResolution();
      if (starterDrawnRef.current) return;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 40) return;
      starterDrawnRef.current = true;
      ctx.save();
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(56, 189, 248, 0.55)';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      const startX = rect.width * 0.14;
      const midY = rect.height * 0.64;
      ctx.moveTo(startX, midY);
      ctx.bezierCurveTo(
        rect.width * 0.3,
        midY - 42,
        rect.width * 0.48,
        midY + 34,
        rect.width * 0.7,
        midY - 20
      );
      ctx.stroke();
      ctx.strokeStyle = '#FBBF24';
      ctx.shadowColor = 'rgba(251, 191, 36, 0.55)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(rect.width * 0.74, midY - 24, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }, reducedMotion ? 60 : 420);
    return () => window.clearTimeout(timer);
  }, [scene, reducedMotion, syncCanvasResolution]);

  const getRelativePoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    /* Correct for the scene zoom transform: map client px to canvas css px. */
    const cssW = canvas.width / dprRef.current;
    const cssH = canvas.height / dprRef.current;
    return {
      x: ((e.clientX - rect.left) / rect.width) * cssW,
      y: ((e.clientY - rect.top) / rect.height) * cssH
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getRelativePoint(e);
    lastPointRef.current = pt;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = penColor;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPointRef.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getRelativePoint(e);
    ctx.save();
    ctx.strokeStyle = penColor;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = `${penColor}88`;
    ctx.shadowBlur = 9;
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    ctx.restore();
    lastPointRef.current = pt;
  };

  const handleCanvasPointerUp = () => {
    if (drawingRef.current) {
      drawingRef.current = false;
      lastPointRef.current = null;
      setStrokeCount((c) => c + 1);
      setXpPoints((xp) => xp + 5);
    }
  };

  const clearMiniCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setStrokeCount(0);
  };

  const triggerReaction = (emoji: string, label: string) => {
    const id = reactionIdRef.current++;
    const xPercent = 18 + Math.floor(Math.random() * 64);
    setReactions((prev) => [...prev.slice(-8), { id, emoji, label, xPercent }]);
    setXpPoints((xp) => xp + 3);
    window.setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== id));
    }, 1050);
  };

  const handleAnswerMiniQuiz = (idx: number) => {
    if (quizAnswer === 1) return;
    setQuizAnswer(idx);
    if (idx === 1) {
      setXpPoints((xp) => xp + 25);
      setStreakCount((s) => s + 1);
      triggerReaction('🏆', '+25 نقطة');
    }
  };

  /* ---------- Room code + auth-aware routes (unchanged logic) ---------- */
  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!cleaned) {
      setCodeError('اكتب كود الحصة اللي المستر بعتهولك عشان تدخل على طول.');
      return;
    }
    setCodeError('');
    navigate(`/room/${encodeURIComponent(cleaned)}`);
  };

  const dashboardRoute =
    profile?.account_status && profile.account_status !== 'approved'
      ? '/pending'
      : profile?.role === 'admin'
      ? '/admin'
      : profile?.role === 'teacher'
      ? '/teacher'
      : '/student';

  const dashboardLabel =
    profile?.account_status && profile.account_status !== 'approved'
      ? 'طلبك وصل للمستر — تابع الحالة'
      : profile?.role === 'admin'
      ? 'دخول الإدارة'
      : profile?.role === 'teacher'
      ? 'افتح مساحة المعلم'
      : 'افتح مساحتي';

  /* ---------- Scene transition styling (inward zoom) ---------- */
  const sceneStyle = (index: number): React.CSSProperties => {
    const active = index === scene;
    if (reducedMotion) {
      return {
        opacity: active ? 1 : 0,
        visibility: active ? 'visible' : 'hidden',
        pointerEvents: active ? 'auto' : 'none',
        transition: `opacity 220ms ease, visibility 0s linear ${active ? '0s' : '220ms'}`
      };
    }
    const passed = index < scene; /* already flown through: grows past camera */
    return {
      opacity: active ? 1 : 0,
      visibility: active ? 'visible' : 'hidden',
      pointerEvents: active ? 'auto' : 'none',
      transform: active
        ? 'scale(1)'
        : passed
        ? 'scale(1.22)'
        : 'scale(0.84)',
      filter: active ? 'blur(0px)' : 'blur(12px)',
      transition:
        `opacity 780ms cubic-bezier(0.22, 0.9, 0.28, 1), ` +
        `transform 880ms cubic-bezier(0.22, 0.9, 0.28, 1), ` +
        `filter 780ms ease, visibility 0s linear ${active ? '0s' : '880ms'}`
    };
  };

  const rise = (index: number, delay = 0) => ({
    className: scene === index && !reducedMotion ? 'ns-home-rise' : undefined,
    style: { animationDelay: `${delay}ms` } as React.CSSProperties
  });

  /* ---------- Presentational helpers ---------- */
  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050A18]';
  const primaryCta = `inline-flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-[#2E7CF6] to-[#38BDF8] px-7 py-3 text-base font-extrabold text-[#04122B] shadow-[0_14px_38px_-10px_rgba(46,124,246,0.75)] transition hover:-translate-y-0.5 ${focusRing}`;
  const ghostCta = `inline-flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border border-[#38BDF8]/35 bg-[#0A1226]/70 px-6 py-3 text-base font-bold text-[#F4F7FF] backdrop-blur transition hover:border-[#38BDF8]/70 hover:bg-[#101B36]/80 ${focusRing}`;
  const card =
    'rounded-3xl border border-[#38BDF8]/15 bg-gradient-to-b from-[#16244A]/70 to-[#0A1226]/90 p-5 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.8)] backdrop-blur sm:p-6';
  const eyebrow =
    'inline-flex items-center gap-2 rounded-full border border-[#38BDF8]/30 bg-[#0A1226]/70 px-4 py-1.5 text-sm font-bold text-[#38BDF8]';
  const sceneShell = 'absolute inset-0';
  const sceneScroll =
    'h-full overflow-y-auto overscroll-contain px-4 pb-32 pt-24 sm:px-8 sm:pt-28';
  const sceneInner = 'mx-auto flex min-h-full w-full max-w-6xl flex-col justify-center';

  const liveFeatures = [
    { icon: Video, title: 'شوف المستر لايف', text: 'الحصة بتوصلك صوت وصورة وانت في مكانك، من غير ما تضيّع وقت في المواصلات.' },
    { icon: PenTool, title: 'سبورة بتتشرح قدامك', text: 'كل خطوة بتتكتب وبتترسم لحظة بلحظة، فبتتابع الفكرة وهي بتتبني مش النتيجة بس.' },
    { icon: Users, title: 'اسأل وشارك في الحصة', text: 'ارفع إيدك، ابعت سؤالك، وردّ على المستر وانت قاعد مع زمايلك في نفس اللحظة.' },
    { icon: BookOpen, title: 'كل حاجة محفوظة ليك', text: 'اللي اتشرح واللي كتبته بيفضل موجود ترجعله وقت المراجعة قبل الامتحان.' }
  ];

  const achievements = [
    { icon: Trophy, title: 'كؤوس الإنجاز', text: 'كل محطة بتقفلها بتفتحلك كاس جديد في خزنة بطولاتك.' },
    { icon: Flame, title: 'سلسلة الحماس', text: 'حافظ على أيامك المتتالية وخلي الشعلة مولّعة على طول.' },
    { icon: Zap, title: 'نقاط الخبرة', text: 'كل إجابة صح وكل مشاركة بتزوّد نقاطك وبتقرّبك من المستوى اللي بعده.' },
    { icon: Sparkles, title: 'مستويات البطل', text: 'من أول خطوة في المدار لحد ما تبقى نجم الفيزياء في مجموعتك.' }
  ];

  const quizOptions = ['الجول', 'النيوتن', 'الواط'];
  const reactionButtons = [
    { emoji: '👏', label: 'تصفيق' },
    { emoji: '🔥', label: 'حماس' },
    { emoji: '❤️', label: 'حب' },
    { emoji: '🤯', label: 'انبهار' }
  ];

  return (
    <main
      ref={containerRef}
      dir="rtl"
      aria-label="Nagy-Space — رحلة البطل في مدار الفيزياء"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onMouseMove={handleMouseMove}
      className="fixed inset-0 overflow-hidden bg-[#050A18] text-[#F4F7FF]"
      style={
        {
          fontFamily: "'IBM Plex Sans Arabic', 'Tajawal', sans-serif",
          '--ns-px': 0,
          '--ns-py': 0
        } as React.CSSProperties
      }
    >
      {/* Ambient background: stars + orbit rings with mouse parallax */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div
          className="absolute inset-0"
          style={{
            transform:
              'translate3d(calc(var(--ns-px) * -14px), calc(var(--ns-py) * -10px), 0)'
          }}
        >
          {STARS.map((s, i) => (
            <span
              key={i}
              className="ns-home-twinkle absolute rounded-full"
              style={{
                left: `${s.left}%`,
                top: `${s.top}%`,
                width: s.size + 1,
                height: s.size + 1,
                backgroundColor: s.cyan ? '#38BDF8' : '#F4F7FF',
                animationDelay: `${s.delay}s`
              }}
            />
          ))}
        </div>
        <div
          className="absolute -left-40 top-1/2 h-[560px] w-[560px] -translate-y-1/2 rounded-full border border-[#2E7CF6]/15"
          style={{
            transform:
              'translate3d(calc(var(--ns-px) * 22px), calc(-50% + var(--ns-py) * 16px), 0)'
          }}
        />
        <div
          className="absolute -right-52 top-0 h-[640px] w-[640px] rounded-full border border-[#38BDF8]/10"
          style={{
            transform:
              'translate3d(calc(var(--ns-px) * -26px), calc(var(--ns-py) * -18px), 0)'
          }}
        />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(46,124,246,0.16),transparent_55%),radial-gradient(ellipse_at_bottom,rgba(56,189,248,0.08),transparent_55%)]" />
      </div>

      {/* Header */}
      <header className="absolute inset-x-0 top-0 z-40 flex items-center justify-between gap-3 px-4 py-4 sm:px-8">
        <BrandLogo size="md" showSubtitle />
        <div className="flex items-center gap-2">
          <span className="hidden items-center gap-2 rounded-full border border-[#38BDF8]/25 bg-[#0A1226]/70 px-4 py-2 text-sm font-bold text-[#A8B6D8] backdrop-blur md:inline-flex">
            <Orbit className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
            رحلة البطل في مدار الفيزياء
          </span>
          {user ? (
            <HashLink to={dashboardRoute} className={`${primaryCta} min-h-[44px] px-5 py-2 text-sm`}>
              {dashboardLabel}
            </HashLink>
          ) : (
            <HashLink to="/auth/login" className={`${ghostCta} min-h-[44px] px-5 py-2 text-sm`}>
              عندي حساب — دخول
            </HashLink>
          )}
        </div>
      </header>

      {/* Progress */}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 z-50 h-1 bg-[#101B36]"
      >
        <div
          className="h-full bg-gradient-to-l from-[#2E7CF6] to-[#38BDF8] transition-all duration-700"
          style={{ width: `${((scene + 1) / SCENE_COUNT) * 100}%` }}
        />
      </div>

      {/* ============ Scene 0 — الانطلاق (hero) ============ */}
      <section aria-hidden={scene !== 0} style={sceneStyle(0)} className={sceneShell}>
        <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
          <img
            src="/hero-orbit.webp"
            alt=""
            className="h-full w-full scale-110 object-cover"
            style={{
              transform:
                'scale(1.1) translate3d(calc(var(--ns-px) * -18px), calc(var(--ns-py) * -12px), 0)'
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#050A18] via-[#050A18]/55 to-[#050A18]/25" />
          <div className="absolute inset-0 bg-gradient-to-l from-[#050A18]/85 via-[#050A18]/35 to-transparent" />
        </div>
        <div data-scene-scroll className={`${sceneScroll} relative`}>
          <div className={sceneInner}>
            <div className="max-w-3xl">
              <p {...rise(0, 60)} className={`${eyebrow} ${rise(0, 60).className ?? ''}`}>
                <Rocket className="h-4 w-4" aria-hidden="true" />
                المحطة ٠١ · الانطلاق
              </p>
              <h1
                {...rise(0, 140)}
                style={{ ...headingFont, ...rise(0, 140).style }}
                className={`mt-5 text-4xl font-black leading-[1.2] sm:text-6xl sm:leading-[1.15] ${rise(0, 140).className ?? ''}`}
              >
                الفيزياء مش حفظ…
                <span className="block bg-gradient-to-l from-[#2E7CF6] to-[#38BDF8] bg-clip-text text-transparent">
                  دي رحلة هتقفلها
                </span>
              </h1>
              <p
                {...rise(0, 240)}
                className={`mt-5 max-w-2xl text-lg leading-relaxed text-[#D7E2F7] sm:text-xl ${rise(0, 240).className ?? ''}`}
              >
                في <span dir="ltr" className="font-bold text-[#F4F7FF]">Nagy-Space</span> بتحضر
                حصة لايف مع المستر، وبتتابع الشرح على سبورة تفاعلية، وبعدين بتتحدى نفسك
                وزمايلك في أسئلة بتجمع بيها نقاط وتطلع مستويات — كل ده من مكان واحد.
              </p>
              <div
                {...rise(0, 340)}
                className={`mt-8 flex flex-wrap items-center gap-3 ${rise(0, 340).className ?? ''}`}
              >
                {user ? (
                  <HashLink to={dashboardRoute} className={primaryCta}>
                    <Rocket className="h-5 w-5" aria-hidden="true" />
                    {dashboardLabel}
                  </HashLink>
                ) : (
                  <HashLink to="/auth/register?role=student" className={primaryCta}>
                    <Rocket className="h-5 w-5" aria-hidden="true" />
                    ابدأ رحلتك كطالب
                  </HashLink>
                )}
                <button type="button" onClick={() => goTo(2, true)} className={ghostCta}>
                  <PenTool className="h-5 w-5 text-[#38BDF8]" aria-hidden="true" />
                  جرّب السبورة
                </button>
                <button type="button" onClick={jumpToRoomCode} className={ghostCta}>
                  <Radio className="h-5 w-5 text-[#38BDF8]" aria-hidden="true" />
                  عندك كود حصة؟
                </button>
              </div>
              <ul
                {...rise(0, 440)}
                className={`mt-8 flex flex-wrap gap-2 text-sm font-bold text-[#A8B6D8] ${rise(0, 440).className ?? ''}`}
              >
                {['حصة لايف مع المستر', 'سبورة تفاعلية', 'تحديات ونقاط ومستويات'].map((t) => (
                  <li
                    key={t}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#050A18]/60 px-3.5 py-2 backdrop-blur"
                  >
                    <CheckCircle2 className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* ============ Scene 1 — الحصة الحية ============ */}
      <section aria-hidden={scene !== 1} style={sceneStyle(1)} className={sceneShell}>
        <div data-scene-scroll className={sceneScroll}>
          <div className={sceneInner}>
            <p {...rise(1, 60)} className={`${eyebrow} self-start ${rise(1, 60).className ?? ''}`}>
              <Radio className="h-4 w-4" aria-hidden="true" />
              المحطة ٠٢ · الحصة الحية
            </p>
            <h2
              {...rise(1, 140)}
              style={{ ...headingFont, ...rise(1, 140).style }}
              className={`mt-4 max-w-3xl text-3xl font-black leading-snug sm:text-5xl ${rise(1, 140).className ?? ''}`}
            >
              كأنك قاعد في أول صف…
              <span className="text-[#38BDF8]"> وانت في بيتك</span>
            </h2>
            <p
              {...rise(1, 220)}
              className={`mt-4 max-w-2xl text-lg leading-relaxed text-[#A8B6D8] ${rise(1, 220).className ?? ''}`}
            >
              ادخل بكود الحصة وهتلاقي المستر بيشرح لايف على سبورة بتتحرك قدامك،
              وانت بتسأل وبتشارك في نفس اللحظة.
            </p>
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              {liveFeatures.map((f, i) => (
                <article
                  key={f.title}
                  {...rise(1, 300 + i * 90)}
                  className={`${card} ${rise(1, 300 + i * 90).className ?? ''}`}
                >
                  <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#2E7CF6]/15 text-[#38BDF8]">
                    <f.icon className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <h3 style={headingFont} className="mt-4 text-xl font-extrabold">
                    {f.title}
                  </h3>
                  <p className="mt-2 leading-relaxed text-[#A8B6D8]">{f.text}</p>
                </article>
              ))}
            </div>
            <div
              {...rise(1, 700)}
              className={`mt-6 flex flex-wrap items-center gap-3 ${rise(1, 700).className ?? ''}`}
            >
              <span className="inline-flex items-center gap-2 rounded-full border border-[#FB7185]/40 bg-[#FB7185]/10 px-4 py-2 text-sm font-extrabold text-[#FDA4AF]">
                <span className="nb-live-pulse h-2.5 w-2.5 rounded-full bg-[#FB7185]" aria-hidden="true" />
                الحصة شغالة دلوقتي
              </span>
              <button type="button" onClick={jumpToRoomCode} className={ghostCta}>
                <Radio className="h-5 w-5 text-[#38BDF8]" aria-hidden="true" />
                معايا كود — دخّلني الحصة
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ============ Scene 2 — التحدي واللعب (interactive demo) ============ */}
      <section aria-hidden={scene !== 2} style={sceneStyle(2)} className={sceneShell}>
        <div data-scene-scroll className={sceneScroll}>
          <div className={sceneInner}>
            <p {...rise(2, 60)} className={`${eyebrow} self-start ${rise(2, 60).className ?? ''}`}>
              <Swords className="h-4 w-4" aria-hidden="true" />
              المحطة ٠٣ · التحدي واللعب
            </p>
            <h2
              {...rise(2, 140)}
              style={{ ...headingFont, ...rise(2, 140).style }}
              className={`mt-4 text-3xl font-black leading-snug sm:text-5xl ${rise(2, 140).className ?? ''}`}
            >
              جرّب بنفسك… <span className="text-[#38BDF8]">ارسم، جاوب، واكسب</span>
            </h2>
            <p
              {...rise(2, 220)}
              className={`mt-3 max-w-2xl text-lg leading-relaxed text-[#A8B6D8] ${rise(2, 220).className ?? ''}`}
            >
              دي سبورة صغيرة من اللي هتلاقيها جوه الحصة. ارسم عليها، جاوب على السؤال،
              وشوف نقاطك وهي بتزيد.
            </p>

            <div className="mt-7 grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
              {/* Mini board */}
              <div {...rise(2, 300)} className={`${card} relative p-4 sm:p-5 ${rise(2, 300).className ?? ''}`}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex gap-1.5" role="group" aria-label="أدوات السبورة التجريبية">
                    {(
                      [
                        { id: 'draw', label: 'ارسم' },
                        { id: 'equation', label: 'المعادلة' },
                        { id: 'quiz', label: 'التحدي' }
                      ] as { id: PlaygroundOverlay; label: string }[]
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        aria-pressed={overlayMode === tab.id}
                        onClick={() => setOverlayMode(tab.id)}
                        className={`min-h-[44px] rounded-xl px-4 py-2 text-sm font-extrabold transition ${focusRing} ${
                          overlayMode === tab.id
                            ? 'bg-[#2E7CF6] text-white'
                            : 'bg-[#101B36] text-[#A8B6D8] hover:text-[#F4F7FF]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {PEN_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        aria-label={c.label}
                        aria-pressed={penColor === c.hex}
                        onClick={() => setPenColor(c.hex)}
                        className={`flex h-11 w-11 items-center justify-center rounded-xl transition ${focusRing} ${
                          penColor === c.hex ? 'bg-[#101B36] ring-2 ring-[#38BDF8]' : 'hover:bg-[#101B36]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="h-5 w-5 rounded-full border-2 border-white/30"
                          style={{ backgroundColor: c.hex }}
                        />
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-label="امسح السبورة"
                      onClick={clearMiniCanvas}
                      className={`flex h-11 w-11 items-center justify-center rounded-xl text-[#A8B6D8] transition hover:bg-[#101B36] hover:text-[#F4F7FF] ${focusRing}`}
                    >
                      <Eraser className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="relative overflow-hidden rounded-2xl border border-[#38BDF8]/20 bg-[#071022] bg-[linear-gradient(rgba(56,189,248,0.06)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.06)_1px,transparent_1px)] bg-[size:28px_28px]">
                  <canvas
                    ref={canvasRef}
                    aria-label="سبورة تجريبية — ارسم عليها بإصبعك أو بالماوس"
                    className="block h-56 w-full cursor-crosshair touch-none sm:h-64"
                    onPointerDown={handleCanvasPointerDown}
                    onPointerMove={handleCanvasPointerMove}
                    onPointerUp={handleCanvasPointerUp}
                    onPointerLeave={handleCanvasPointerUp}
                    onPointerCancel={handleCanvasPointerUp}
                  />
                  {overlayMode === 'equation' && (
                    <p
                      dir="ltr"
                      className="pointer-events-none absolute left-4 top-4 rounded-xl bg-[#050A18]/80 px-4 py-2 text-xl font-extrabold text-[#38BDF8]"
                      style={headingFont}
                    >
                      F = m × a
                    </p>
                  )}
                  {overlayMode === 'quiz' && (
                    <p className="pointer-events-none absolute right-4 top-4 rounded-xl bg-[#050A18]/80 px-4 py-2 text-sm font-extrabold text-[#FBBF24]">
                      التحدي شغال — جاوب تحت واكسب ٢٥ نقطة
                    </p>
                  )}
                  {overlayMode === 'draw' && strokeCount === 0 && (
                    <p className="pointer-events-none absolute bottom-3 right-4 text-sm font-bold text-[#7286B3]">
                      ارسم موجة أو سهم قوة هنا…
                    </p>
                  )}
                  {reactions.map((r) => (
                    <span
                      key={r.id}
                      aria-hidden="true"
                      className="nb-float-reaction pointer-events-none absolute bottom-4 text-3xl"
                      style={{ left: `${r.xPercent}%` }}
                    >
                      {r.emoji}
                    </span>
                  ))}
                </div>
                <p className="mt-3 text-sm font-bold text-[#A8B6D8]" aria-live="polite">
                  {strokeCount > 0
                    ? `رسمت ${strokeCount} ${strokeCount === 1 ? 'مرة' : 'مرات'} — كل رسمة بـ ٥ نقاط.`
                    : 'كل رسمة على السبورة بتزودك ٥ نقاط.'}
                </p>
              </div>

              {/* XP + quiz + reactions */}
              <div className="flex flex-col gap-4">
                <div {...rise(2, 380)} className={`${card} ${rise(2, 380).className ?? ''}`}>
                  <div className="flex items-center justify-between gap-3">
                    <p className="inline-flex items-center gap-2 font-extrabold text-[#FBBF24]">
                      <Zap className="h-5 w-5" aria-hidden="true" />
                      نقاطك: <span aria-live="polite">{xpPoints}</span>
                    </p>
                    <p className="inline-flex items-center gap-2 font-extrabold text-[#FBBF24]">
                      <Flame className="h-5 w-5" aria-hidden="true" />
                      سلسلة {streakCount} أيام
                    </p>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="تقدمك للمستوى اللي بعده"
                    aria-valuemin={0}
                    aria-valuemax={200}
                    aria-valuenow={Math.min(xpPoints, 200)}
                    className="mt-3 h-3 overflow-hidden rounded-full bg-[#101B36]"
                  >
                    <div
                      className="h-full rounded-full bg-gradient-to-l from-[#F59E0B] to-[#FBBF24] transition-all duration-500"
                      style={{ width: `${Math.min(100, (xpPoints / 200) * 100)}%` }}
                    />
                  </div>
                  <p className="mt-2 text-sm text-[#A8B6D8]">قرّبت من المستوى اللي بعده — كمّل!</p>
                </div>

                <div {...rise(2, 460)} className={`${card} ${rise(2, 460).className ?? ''}`}>
                  <h3 style={headingFont} className="text-lg font-extrabold">
                    سؤال سريع: إيه وحدة قياس القوة؟
                  </h3>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {quizOptions.map((opt, i) => {
                      const isCorrect = i === 1;
                      const chosen = quizAnswer === i;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => handleAnswerMiniQuiz(i)}
                          aria-pressed={chosen}
                          className={`min-h-[48px] rounded-xl px-2 py-2.5 font-extrabold transition ${focusRing} ${
                            quizAnswer !== null && isCorrect
                              ? 'bg-[#34D399] text-[#04122B]'
                              : chosen
                              ? 'bg-[#FB7185] text-[#2B0410]'
                              : 'bg-[#101B36] text-[#F4F7FF] hover:bg-[#16244A]'
                          }`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-3 min-h-[24px] text-sm font-bold" aria-live="polite">
                    {quizAnswer === 1 ? (
                      <span className="inline-flex items-center gap-1.5 text-[#34D399]">
                        <Trophy className="h-4 w-4" aria-hidden="true" />
                        صح يا بطل! +٢٥ نقطة وسلسلتك زادت يوم.
                      </span>
                    ) : quizAnswer !== null ? (
                      <span className="text-[#FDA4AF]">مش دي… فكّر في اسم العالم اللي وحدة القوة على اسمه، وجرّب تاني.</span>
                    ) : (
                      <span className="text-[#A8B6D8]">الإجابة الصح بـ ٢٥ نقطة.</span>
                    )}
                  </p>
                </div>

                <div {...rise(2, 540)} className={`${card} ${rise(2, 540).className ?? ''}`}>
                  <h3 style={headingFont} className="text-lg font-extrabold">
                    تفاعل زي ما هتعمل في الحصة
                  </h3>
                  <div className="mt-3 flex gap-2">
                    {reactionButtons.map((r) => (
                      <button
                        key={r.label}
                        type="button"
                        aria-label={`ابعت تفاعل ${r.label}`}
                        onClick={() => triggerReaction(r.emoji, r.label)}
                        className={`flex min-h-[48px] flex-1 items-center justify-center rounded-xl bg-[#101B36] text-2xl transition hover:-translate-y-0.5 hover:bg-[#16244A] ${focusRing}`}
                      >
                        <span aria-hidden="true">{r.emoji}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ============ Scene 3 — اسأل Σ والإنجاز ============ */}
      <section aria-hidden={scene !== 3} style={sceneStyle(3)} className={sceneShell}>
        <div data-scene-scroll className={sceneScroll}>
          <div className={sceneInner}>
            <p {...rise(3, 60)} className={`${eyebrow} self-start ${rise(3, 60).className ?? ''}`}>
              <Sigma className="h-4 w-4" aria-hidden="true" />
              المحطة ٠٤ · اسأل Σ والإنجاز
            </p>
            <h2
              {...rise(3, 140)}
              style={{ ...headingFont, ...rise(3, 140).style }}
              className={`mt-4 max-w-3xl text-3xl font-black leading-snug sm:text-5xl ${rise(3, 140).className ?? ''}`}
            >
              وقفت في مسألة؟ <span className="text-[#38BDF8]">اسأل Σ</span> في أي وقت
            </h2>
            <p
              {...rise(3, 220)}
              className={`mt-4 max-w-2xl text-lg leading-relaxed text-[#A8B6D8] ${rise(3, 220).className ?? ''}`}
            >
              مساعدك الذكي جوه المنصة بيشرحلك الفكرة خطوة بخطوة لحد ما توصل للحل بنفسك،
              وكل تقدم بتعمله بيتحوّل لإنجاز يتشاف ويتحتفل بيه.
            </p>

            <div className="mt-8 grid items-start gap-5 lg:grid-cols-2">
              <div {...rise(3, 300)} className={`${card} ${rise(3, 300).className ?? ''}`}>
                <p className="flex items-center gap-2 font-extrabold">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#2E7CF6]/15 text-[#38BDF8]">
                    <Sigma className="h-5 w-5" aria-hidden="true" />
                  </span>
                  اسأل Σ
                </p>
                <div className="mt-4 space-y-3">
                  <p className="mr-auto w-fit max-w-[90%] rounded-2xl rounded-bl-md bg-[#2E7CF6] px-4 py-3 font-bold text-white">
                    ليه الجسم بيتحرك بسرعة ثابتة لو محصلة القوى عليه بصفر؟
                  </p>
                  <p className="w-fit max-w-[92%] rounded-2xl rounded-br-md bg-[#101B36] px-4 py-3 leading-relaxed text-[#D7E2F7]">
                    سؤال حلو! لو محصلة القوى بصفر يبقى مفيش حاجة بتسرّع الجسم ولا بتبطّأه،
                    فبيكمّل زي ما هو: لو واقف يفضل واقف، ولو ماشي يفضل ماشي بنفس السرعة.
                    تحب نجربها بمثال بأرقام؟
                  </p>
                </div>
                <ul className="mt-5 space-y-2 text-[#A8B6D8]">
                  {['شرح خطوة بخطوة مش إجابة جاهزة', 'أمثلة بأرقام لحد ما الفكرة تثبت', 'متاح وانت بتذاكر في أي وقت'].map(
                    (t) => (
                      <li key={t} className="flex items-center gap-2 font-bold">
                        <CheckCircle2 className="h-5 w-5 shrink-0 text-[#38BDF8]" aria-hidden="true" />
                        {t}
                      </li>
                    )
                  )}
                </ul>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                {achievements.map((a, i) => (
                  <article
                    key={a.title}
                    {...rise(3, 380 + i * 90)}
                    className={`${card} ${rise(3, 380 + i * 90).className ?? ''}`}
                  >
                    <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FBBF24]/12 text-[#FBBF24]">
                      <a.icon className="h-6 w-6" aria-hidden="true" />
                    </span>
                    <h3 style={headingFont} className="mt-4 text-lg font-extrabold">
                      {a.title}
                    </h3>
                    <p className="mt-1.5 leading-relaxed text-[#A8B6D8]">{a.text}</p>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ============ Scene 4 — ابدأ رحلتك ============ */}
      <section aria-hidden={scene !== 4} style={sceneStyle(4)} className={sceneShell}>
        <div data-scene-scroll className={sceneScroll}>
          <div className={sceneInner}>
            <p {...rise(4, 60)} className={`${eyebrow} self-start ${rise(4, 60).className ?? ''}`}>
              <Rocket className="h-4 w-4" aria-hidden="true" />
              المحطة ٠٥ · ابدأ رحلتك
            </p>
            <h2
              {...rise(4, 140)}
              style={{ ...headingFont, ...rise(4, 140).style }}
              className={`mt-4 max-w-3xl text-3xl font-black leading-snug sm:text-5xl ${rise(4, 140).className ?? ''}`}
            >
              المدار جاهز… <span className="text-[#38BDF8]">ناقص بس البطل</span>
            </h2>
            <p
              {...rise(4, 220)}
              className={`mt-4 max-w-2xl text-lg leading-relaxed text-[#A8B6D8] ${rise(4, 220).className ?? ''}`}
            >
              سجّل حسابك واختار المستر بتاعك، أو ادخل حصتك على طول لو معاك الكود.
            </p>

            <div className="mt-8 grid items-start gap-5 lg:grid-cols-2">
              <div className="flex flex-col gap-4">
                {user ? (
                  <div {...rise(4, 300)} className={`${card} ${rise(4, 300).className ?? ''}`}>
                    <h3 style={headingFont} className="flex items-center gap-2 text-xl font-extrabold">
                      <GraduationCap className="h-6 w-6 text-[#38BDF8]" aria-hidden="true" />
                      أهلًا بيك من جديد
                    </h3>
                    <p className="mt-2 leading-relaxed text-[#A8B6D8]">
                      رحلتك شغالة بالفعل — كمّل من مكان ما وقفت.
                    </p>
                    <HashLink to={dashboardRoute} className={`${primaryCta} mt-5`}>
                      <Rocket className="h-5 w-5" aria-hidden="true" />
                      {dashboardLabel}
                    </HashLink>
                  </div>
                ) : (
                  <>
                    <div {...rise(4, 300)} className={`${card} ${rise(4, 300).className ?? ''}`}>
                      <h3 style={headingFont} className="flex items-center gap-2 text-xl font-extrabold">
                        <GraduationCap className="h-6 w-6 text-[#38BDF8]" aria-hidden="true" />
                        أنا طالب
                      </h3>
                      <p className="mt-2 leading-relaxed text-[#A8B6D8]">
                        اعمل حسابك، اختار المستر ومجموعتك، وابدأ تجمع نقاط من أول حصة.
                      </p>
                      <HashLink to="/auth/register?role=student" className={`${primaryCta} mt-5`}>
                        <Rocket className="h-5 w-5" aria-hidden="true" />
                        ابدأ رحلتك كطالب
                      </HashLink>
                    </div>
                    <div {...rise(4, 390)} className={`${card} ${rise(4, 390).className ?? ''}`}>
                      <h3 style={headingFont} className="flex items-center gap-2 text-xl font-extrabold">
                        <Users className="h-6 w-6 text-[#38BDF8]" aria-hidden="true" />
                        أنا مدرّس
                      </h3>
                      <p className="mt-2 leading-relaxed text-[#A8B6D8]">
                        افتح مساحتك، اعمل مجموعاتك، واشرح لايف على سبورة طلابك هيحبوها.
                      </p>
                      <HashLink to="/auth/register?role=teacher" className={`${ghostCta} mt-5`}>
                        افتح مساحة المعلم
                      </HashLink>
                    </div>
                  </>
                )}
              </div>

              <form
                {...rise(4, 380)}
                onSubmit={handleJoinRoom}
                className={`${card} ${rise(4, 380).className ?? ''}`}
                aria-label="الدخول بكود الحصة"
              >
                <h3 style={headingFont} className="flex items-center gap-2 text-xl font-extrabold">
                  <Radio className="h-6 w-6 text-[#38BDF8]" aria-hidden="true" />
                  عندك كود حصة؟
                </h3>
                <p className="mt-2 leading-relaxed text-[#A8B6D8]">
                  اكتب الكود اللي المستر بعتهولك وادخل الحصة على طول.
                </p>
                <label htmlFor="ns-room-code" className="mt-5 block text-sm font-extrabold text-[#A8B6D8]">
                  كود الحصة
                </label>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    ref={roomInputRef}
                    id="ns-room-code"
                    type="text"
                    value={roomCode}
                    onChange={(e) => {
                      setRoomCode(e.target.value);
                      if (codeError) setCodeError('');
                    }}
                    placeholder="مثال: PHYSICS-101"
                    autoComplete="off"
                    autoCapitalize="characters"
                    aria-invalid={codeError ? true : undefined}
                    aria-describedby={codeError ? 'ns-room-code-error' : undefined}
                    className={`min-h-[52px] flex-1 rounded-2xl border border-[#38BDF8]/25 bg-[#050A18]/80 px-4 py-3 text-lg font-extrabold uppercase tracking-widest text-[#F4F7FF] placeholder:font-bold placeholder:normal-case placeholder:tracking-normal placeholder:text-[#7286B3] ${focusRing}`}
                  />
                  <button type="submit" className={primaryCta}>
                    ادخل الحصة
                    <ArrowLeft className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
                {codeError && (
                  <p id="ns-room-code-error" role="alert" className="mt-3 font-bold text-[#FDA4AF]">
                    {codeError}
                  </p>
                )}
                {!user && (
                  <p className="mt-5 text-[#A8B6D8]">
                    عندك حساب أصلًا؟{' '}
                    <HashLink
                      to="/auth/login"
                      className={`inline-flex min-h-[44px] items-center font-extrabold text-[#38BDF8] underline-offset-4 hover:underline ${focusRing} rounded-lg px-1`}
                    >
                      سجّل دخولك من هنا
                    </HashLink>
                  </p>
                )}
              </form>
            </div>

            <footer
              {...rise(4, 520)}
              className={`mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5 text-sm font-bold text-[#7286B3] ${rise(4, 520).className ?? ''}`}
            >
              <BrandLogo size="sm" />
              <p>رحلة البطل في مدار الفيزياء — كل مجهود بيتحسب، والدرجة النهائية بتتقفل.</p>
            </footer>
          </div>
        </div>
      </section>

      {/* Navigation: prev / station dots / next + hint */}
      <nav
        aria-label="محطات الرحلة"
        className="absolute inset-x-0 bottom-0 z-40 px-3 pb-4 sm:px-8 sm:pb-6"
      >
        {scene < SCENE_COUNT - 1 && (
          <p
            aria-hidden="true"
            className="pointer-events-none mb-2 flex items-center justify-center gap-1 text-sm font-extrabold text-[#A8B6D8]"
          >
            مرّر للداخل
            <ChevronDown className={`h-4 w-4 text-[#38BDF8] ${reducedMotion ? '' : 'ns-home-hint'}`} />
          </p>
        )}
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 rounded-3xl border border-[#38BDF8]/20 bg-[#0A1226]/85 p-2 shadow-[0_18px_50px_-18px_rgba(0,0,0,0.85)] backdrop-blur">
          <button
            type="button"
            onClick={goPrev}
            disabled={scene === 0}
            aria-label="المحطة اللي فاتت"
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-2xl px-3 font-extrabold text-[#F4F7FF] transition enabled:hover:bg-[#101B36] disabled:cursor-not-allowed disabled:opacity-35 ${focusRing}`}
          >
            <ArrowRight className="h-5 w-5" aria-hidden="true" />
            <span className="hidden sm:inline">اللي فاتت</span>
          </button>

          <ol className="flex items-center gap-1 sm:gap-2">
            {STATIONS.map((s, i) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => goTo(i, true)}
                  aria-label={`روح لمحطة ${s.label}`}
                  aria-current={scene === i ? 'step' : undefined}
                  className={`flex min-h-[44px] min-w-[44px] flex-col items-center justify-center rounded-2xl px-2 py-1 transition ${focusRing} ${
                    scene === i
                      ? 'bg-[#2E7CF6]/20 text-[#F4F7FF]'
                      : 'text-[#7286B3] hover:bg-[#101B36] hover:text-[#A8B6D8]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`rounded-full transition-all ${
                      scene === i ? 'h-2.5 w-7 bg-[#38BDF8]' : 'h-2.5 w-2.5 bg-current'
                    }`}
                  />
                  <span className="mt-1 hidden text-xs font-extrabold leading-none lg:block">
                    {s.step} {s.label}
                  </span>
                </button>
              </li>
            ))}
          </ol>

          <button
            type="button"
            onClick={goNext}
            disabled={scene === SCENE_COUNT - 1}
            aria-label="المحطة اللي جاية"
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-2xl px-3 font-extrabold text-[#F4F7FF] transition enabled:hover:bg-[#101B36] disabled:cursor-not-allowed disabled:opacity-35 ${focusRing}`}
          >
            <span className="hidden sm:inline">اللي جاية</span>
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-2 text-center text-xs font-bold text-[#7286B3]" aria-live="polite">
          المحطة {STATIONS[scene].step} من ٠٥ · {STATIONS[scene].label}
        </p>
      </nav>
    </main>
  );
};
