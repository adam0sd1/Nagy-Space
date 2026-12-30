import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Eraser,
  FileText,
  Flame,
  GraduationCap,
  Layers,
  PenTool,
  Radio,
  Sparkles,
  Trophy,
  Type,
  Users,
  Zap
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { HashLink, navigate } from '../router';
import { useAuth } from '../state/auth';

type PlaygroundOverlay = 'draw' | 'equation' | 'quiz';

interface FloatingReaction {
  id: number;
  emoji: string;
  label: string;
  xPercent: number;
}

const PEN_COLORS = [
  { id: 'azure', hex: '#4D8DFF', label: 'أزرق سماوي' },
  { id: 'gold', hex: '#F59E0B', label: 'ذهبي متوهج' },
  { id: 'mint', hex: '#34D399', label: 'أخضر نعناعي' }
] as const;

const LEARNING_LOOP_STEPS = [
  {
    id: 'sketch',
    step: '٠١',
    title: 'ارسم فكرتك بحرية لانهائية',
    goal: 'كسر جمود الشرح التقليدي والشاشات الصامتة',
    mechanism: 'سبورة  معززة بـ 12 خطاً عربياً وحركة حدود نيون وطيف ألوان بسرعة 60 إطار/ثانية.',
    outcome: 'المعلومة البصرية تترسخ فوراً، والطالب يتابع الشرح بعينه وتركيزه كامل.'
  },
  {
    id: 'interact',
    step: '٠٢',
    title: 'تفاعل مباشر واختبارات خاطفة',
    goal: 'تحويل الطالب من مستمع سلبي إلى مشارك متحمس',
    mechanism: 'مؤشرات أسماء حية على السبورة، شات فصلي، غرف انتظار ذكية، واستطلاعات واختبارات سريعة بتصحيح لحظي.',
    outcome: 'تفاعل مضاعف طوال الحصة مع رصد فوري لدرجات الفهم لكل طالب.'
  },
  {
    id: 'studio',
    step: '٠٣',
    title: 'معادلات، خرائط، وPDF بضغطة',
    goal: 'تجهيز شرح متكامل للرياضيات والعلوم واللغات في ثوانٍ',
    mechanism: 'استوديو Markdown يدعم KaTeX وmhchem وMermaid وMarkmap، ومعالج PDF يضغط الصفحات إلى WebP داخل المتصفح.',
    outcome: 'لا تضيع وقت الحصة في نسخ المعادلات أو البحث عن المذكرات.'
  },
  {
    id: 'review',
    step: '٠٤',
    title: 'احفظ اللوحة وراجع وقت ما تحب',
    goal: 'ضمان عدم ضياع أي فكرة أو مسألة بعد انتهاء الحصة',
    mechanism: 'حفظ كل حصة كلقطة تفاعلية بصيغة ‎.nboard‎ وتقارير حضور وتفاعل تصدر PDF أو CSV بضغطة واحدة.',
    outcome: 'الطالب يراجع السبورة كاملة بنفس ترتيبها من موبايله قبل الامتحان.'
  }
] as const;

const CAPABILITIES = [
  {
    icon: Sparkles,
    title: 'حركة الحدود · Border Dynamics',
    meta: 'SVG · 60 FPS GPU',
    desc: 'توهج نيون، دوران طيف الألوان، وتدفق الخطوط المتقطعة حول الأشكال والأسهم مع تجميد تلقائي خارج الشاشة.'
  },
  {
    icon: Type,
    title: '12 خطاً عربياً من Google Fonts',
    meta: 'Cairo · Tajawal · Amiri · Lalezar',
    desc: 'ربط مستقل لثلاثة أنماط خطوط داخل السبورة مع محاذاة RTL تلقائية والتفاف دقيق للنص العربي.'
  },
  {
    icon: BookOpen,
    title: 'استوديو Markdown والمعادلات',
    meta: 'KaTeX · mhchem · Mermaid · Markmap',
    desc: 'كتابة المعادلات الفيزيائية والكيميائية والمخططات الانسيابية والخرائط الذهنية داخل كتل تفاعلية آمنة.'
  },
  {
    icon: FileText,
    title: 'معالج PDF وضغط WebP فوري',
    meta: 'Multi-page · Browser Engine',
    desc: 'اسحب ملزمة PDF كاملة أو حدد صفحات المراجعة لتحويلها فوراً إلى صور خفيفة وحادة الوضوح على السبورة.'
  },
  {
    icon: Layers,
    title: 'طبقات رسم فوق مواقع الويب',
    meta: 'Z-Band Overlay Engine',
    desc: 'ضمّن محاكاة علمية أو موقعاً تفاعلياً واكتب وارسم فوقه أو تحته بطبقات حقيقية محفوظة في ملف ‎.nboard‎.'
  },
  {
    icon: Zap,
    title: 'مساعد الذكاء الاصطناعي ومكتبة القصاصات',
    meta: 'Gemini Assist · IndexedDB',
    desc: 'تحليل ما تحدده على السبورة، توليد خرائط ذهنية ومعادلات، وحفظ قصاصاتك الجاهزة للاستخدام المتكرر.'
  }
] as const;

export const HomePage: React.FC = () => {
  const { user, profile } = useAuth();
  const [roomCode, setRoomCode] = useState('');
  const [codeError, setCodeError] = useState('');

  // Interactive Hero Sandbox State
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0].hex);
  const [strokeCount, setStrokeCount] = useState(0);
  const [overlayMode, setOverlayMode] = useState<PlaygroundOverlay>('draw');
  const [xpPoints, setXpPoints] = useState(120);
  const [streakCount, setStreakCount] = useState(3);
  const [quizAnswer, setQuizAnswer] = useState<number | null>(null);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const reactionIdRef = useRef(1);

  // Interactive Learning Loop Tab
  const [activeLoopId, setActiveLoopId] = useState<string>(LEARNING_LOOP_STEPS[0].id);

  // Resize & initialize mini-canvas cleanly
  const syncCanvasResolution = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
    syncCanvasResolution();
    window.addEventListener('resize', syncCanvasResolution);
    return () => window.removeEventListener('resize', syncCanvasResolution);
  }, [syncCanvasResolution]);

  // Draw an inviting starter wave once on mount
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40) return;

    ctx.save();
    ctx.strokeStyle = '#4D8DFF';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(77, 141, 255, 0.55)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    const startX = rect.width * 0.16;
    const midY = rect.height * 0.62;
    ctx.moveTo(startX, midY);
    ctx.bezierCurveTo(
      rect.width * 0.32,
      midY - 46,
      rect.width * 0.5,
      midY + 38,
      rect.width * 0.72,
      midY - 22
    );
    ctx.stroke();

    // Small gold spark accent stroke
    ctx.strokeStyle = '#F59E0B';
    ctx.shadowColor = 'rgba(245, 158, 11, 0.55)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(rect.width * 0.75, midY - 26, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }, []);

  const getRelativePoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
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
      triggerReaction('🏆', '+25 XP');
    }
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!cleaned) {
      setCodeError('أدخل كود الغرفة أو الحصة المباشرة للمتابعة.');
      return;
    }
    setCodeError('');
    navigate(`/room/${encodeURIComponent(cleaned)}`);
  };

  const activeLoop = LEARNING_LOOP_STEPS.find((s) => s.id === activeLoopId) || LEARNING_LOOP_STEPS[0];

  const dashboardRoute =
    profile?.account_status && profile.account_status !== 'approved'
      ? '/pending'
      : profile?.role === 'admin'
      ? '/admin'
      : profile?.role === 'teacher'
      ? '/teacher'
      : '/student';

  return (
    <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#070B16] text-[#EEF2FF]">
      {/* ======================== HERO SECTION ======================== */}
      <section className="relative overflow-hidden border-b border-[#94B3FF]/[0.1]">
        {/* Architectural Dot Grid + Subtle Glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-45"
          style={{
            backgroundImage: 'radial-gradient(circle, #1E2E58 1.25px, transparent 1.75px)',
            backgroundSize: '28px 28px'
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-44 right-1/4 h-[420px] w-[620px] rounded-full bg-[#2D7DFF]/15 blur-[130px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 left-1/4 h-[320px] w-[420px] rounded-full bg-[#F59E0B]/[0.08] blur-[120px]"
        />

        <div className="relative mx-auto grid max-w-6xl gap-10 px-4 py-12 sm:px-6 lg:grid-cols-12 lg:items-center lg:py-16">
          {/* Right Column (Copy + Quick Actions) */}
          <div className="lg:col-span-6 space-y-6">
            <div className="flex items-center gap-3">
              <BrandLogo size="md" showWordmark showSubtitle />
            </div>

            <h1
              className="text-3xl font-black leading-[1.18] tracking-tight text-[#EEF2FF] sm:text-5xl"
              style={{ fontFamily: "'Cairo', sans-serif" }}
            >
              ذاكر بذكاء. ارسم أفكارك. خلّي كل حصة{' '}
              <span className="text-[#4D8DFF]">تجربة ما تتنسيش</span>
            </h1>

            <p className="max-w-xl text-base leading-relaxed text-[#93A4C8] sm:text-lg">
              <strong className="text-[#EEF2FF]">Nagy Space</strong> السبورة التعليمية التفاعلية المصممة لطلاب ومعلمي مصر
              والوطن العربي: سبورة لانهائية بالعربي، رسم نيون متحرك، معادلات وملفات PDF، وحصص مباشرة بتفاعل لحظي يخليك
              تستنى الحصة الجاية.
            </p>

            {/* Primary CTAs */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <HashLink
                to="/room/local"
                className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-[#2D7DFF] px-5 py-3 text-sm font-bold text-white shadow-[0_10px_28px_-8px_rgba(45,125,255,0.7)] hover:bg-[#4D8DFF] transition-colors duration-150 no-underline"
              >
                <PenTool className="h-4 w-4" />
                <span>جرّب السبورة الحرة فوراً</span>
              </HashLink>

              {user ? (
                <HashLink
                  to={dashboardRoute}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-[#34D399]/40 bg-[#34D399]/12 px-5 py-3 text-sm font-bold text-[#34D399] hover:bg-[#34D399] hover:text-[#052116] transition-colors duration-150 no-underline"
                >
                  <span>
                    {profile?.account_status && profile.account_status !== 'approved'
                      ? 'متابعة حالة الحساب'
                      : profile?.role === 'admin'
                      ? 'دخول لوحة الإدارة'
                      : profile?.role === 'teacher'
                      ? 'افتح لوحة المعلم'
                      : 'افتح لوحتي الدراسية'}
                  </span>
                  <ArrowLeft className="h-4 w-4" />
                </HashLink>
              ) : (
                <>
                  <HashLink
                    to="/auth?mode=register&role=student"
                    className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-[#94B3FF]/25 bg-[#0F172C] px-4 py-3 text-sm font-bold text-[#EEF2FF] hover:border-[#4D8DFF] hover:bg-[#172340] transition-colors duration-150 no-underline"
                  >
                    <Users className="h-4 w-4 text-[#4D8DFF]" />
                    <span>سجّل كطالب</span>
                  </HashLink>
                  <HashLink
                    to="/auth?mode=register&role=teacher"
                    className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-4 py-3 text-sm font-bold text-[#FBBF24] hover:bg-[#F59E0B]/20 transition-colors duration-150 no-underline"
                  >
                    <GraduationCap className="h-4 w-4" />
                    <span>ابدأ كمعلم</span>
                  </HashLink>
                </>
              )}
            </div>

            {/* Instant Room Code Join Bar */}
            <form
              onSubmit={handleJoinRoom}
              className="max-w-lg rounded-2xl border border-[#94B3FF]/15 bg-[#0F172C]/90 p-3.5"
            >
              <label
                htmlFor="nb-join-code"
                className="mb-2 flex items-center justify-between text-xs font-semibold text-[#93A4C8]"
              >
                <span className="inline-flex items-center gap-2">
                  <Radio className="h-3.5 w-3.5 text-[#34D399]" />
                  <span>عندك كود حصة مباشرة؟ ادخل في ثانية</span>
                </span>
                <span className="font-mono text-[11px] text-[#627399] nb-tabular">ROOM-CODE</span>
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="nb-join-code"
                  type="text"
                  dir="ltr"
                  value={roomCode}
                  onChange={(e) => {
                    setRoomCode(e.target.value);
                    if (codeError) setCodeError('');
                  }}
                  placeholder="EX: PHYS-2026"
                  className="nb-tabular h-11 flex-1 rounded-xl border border-[#94B3FF]/15 bg-[#070B16] px-3.5 font-mono text-sm uppercase tracking-wider text-[#EEF2FF] placeholder:text-[#627399] focus:border-[#4D8DFF] focus:outline-none"
                />
                <button
                  type="submit"
                  className="h-11 rounded-xl bg-[#172340] border border-[#4D8DFF]/45 px-5 text-sm font-bold text-[#EEF2FF] hover:bg-[#2D7DFF] hover:border-[#2D7DFF] transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  دخول الحصة
                </button>
              </div>
              {codeError && <p className="mt-2 text-xs text-[#FB7185]">{codeError}</p>}
            </form>
          </div>

          {/* Left Column: Interactive Gen-Z Mini Board Playground */}
          <div className="lg:col-span-6">
            <div className="rounded-2xl border border-[#94B3FF]/20 bg-[#0F172C] p-4 sm:p-5 shadow-[0_24px_64px_-18px_rgba(3,9,28,0.9)]">
              {/* Playground Top Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#94B3FF]/[0.1] pb-3 mb-3.5">
                <div className="flex items-center gap-2 text-xs font-bold text-[#EEF2FF]">
                  <Sparkles className="h-4 w-4 text-[#F59E0B]" />
                  <span>جرّب اللوحة بصباعك أو الماوس</span>
                </div>
                <div className="flex items-center gap-3 text-xs font-mono nb-tabular">
                  <span className="inline-flex items-center gap-1 text-[#FBBF24] font-bold">
                    <Flame className="h-3.5 w-3.5" />
                    <span>{streakCount} سلسلة</span>
                  </span>
                  <span className="text-[#627399]">/</span>
                  <span key={xpPoints} className="nb-xp-pop inline-flex items-center gap-1 text-[#4D8DFF] font-bold">
                    <Trophy className="h-3.5 w-3.5" />
                    <span>{xpPoints} XP</span>
                  </span>
                </div>
              </div>

              {/* Interactive Controls */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {PEN_COLORS.map((c) => {
                    const active = penColor === c.hex;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        aria-label={c.label}
                        onClick={() => setPenColor(c.hex)}
                        className={`h-8 w-8 rounded-lg border transition-transform duration-150 cursor-pointer grid place-items-center ${
                          active ? 'border-white scale-105 bg-[#172340]' : 'border-[#94B3FF]/20 bg-[#070B16]'
                        }`}
                      >
                        <span
                          className="h-4 w-4 rounded-full"
                          style={{ backgroundColor: c.hex, boxShadow: active ? `0 0 10px ${c.hex}` : 'none' }}
                        />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={clearMiniCanvas}
                    title="مسح الرسم"
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#94B3FF]/20 bg-[#070B16] px-2.5 text-xs font-semibold text-[#93A4C8] hover:text-[#EEF2FF] cursor-pointer"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    <span>مسح</span>
                  </button>
                </div>

                {/* Overlay Mode Switcher */}
                <div className="flex items-center gap-1 rounded-xl bg-[#070B16] p-1 border border-[#94B3FF]/12">
                  <button
                    type="button"
                    onClick={() => setOverlayMode('draw')}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors duration-150 cursor-pointer ${
                      overlayMode === 'draw' ? 'bg-[#2D7DFF] text-white' : 'text-[#93A4C8] hover:text-[#EEF2FF]'
                    }`}
                  >
                    رسم حر
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverlayMode('equation')}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors duration-150 cursor-pointer ${
                      overlayMode === 'equation' ? 'bg-[#2D7DFF] text-white' : 'text-[#93A4C8] hover:text-[#EEF2FF]'
                    }`}
                  >
                    معادلات
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverlayMode('quiz')}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors duration-150 cursor-pointer ${
                      overlayMode === 'quiz' ? 'bg-[#F59E0B] text-[#070B16]' : 'text-[#93A4C8] hover:text-[#EEF2FF]'
                    }`}
                  >
                    تحدي +25 XP
                  </button>
                </div>
              </div>

              {/* Interactive Canvas Surface */}
              <div
                className="relative h-64 sm:h-72 rounded-xl border border-[#94B3FF]/15 bg-[#070B16] overflow-hidden select-none"
                style={{
                  backgroundImage: 'radial-gradient(circle, #1E2E58 1.1px, transparent 1.5px)',
                  backgroundSize: '20px 20px'
                }}
              >
                <canvas
                  ref={canvasRef}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  onPointerCancel={handleCanvasPointerUp}
                  className="absolute inset-0 h-full w-full touch-none cursor-crosshair"
                />

                {/* Overlay: Equation Card */}
                {overlayMode === 'equation' && (
                  <div className="pointer-events-none absolute top-3 right-3 left-3 grid gap-2 sm:grid-cols-2">
                    <div className="rounded-xl border border-[#4D8DFF]/45 bg-[#0F172C]/92 p-3 shadow-[0_0_24px_rgba(45,125,255,0.2)]">
                      <div className="text-[11px] font-bold text-[#4D8DFF]">فيزياء / تفاضل · KaTeX</div>
                      <div dir="ltr" className="mt-1 font-mono text-xs sm:text-sm text-[#EEF2FF]">
                        ∫ e⁻ˣ² dx = √π · F = ma
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#F59E0B]/45 bg-[#0F172C]/92 p-3">
                      <div className="text-[11px] font-bold text-[#FBBF24]">كيمياء · mhchem</div>
                      <div dir="ltr" className="mt-1 font-mono text-xs sm:text-sm text-[#EEF2FF]">
                        2H₂ + O₂ → 2H₂O + ΔH
                      </div>
                    </div>
                  </div>
                )}

                {/* Overlay: Interactive Quick Challenge */}
                {overlayMode === 'quiz' && (
                  <div className="absolute inset-x-3 top-3 rounded-xl border border-[#F59E0B]/40 bg-[#0F172C]/95 p-3.5 space-y-2.5 shadow-xl">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-[#FBBF24]">اختبار سريع داخل الحصة</span>
                      <span className="font-mono text-[#93A4C8] nb-tabular">+25 XP</span>
                    </div>
                    <p className="text-xs sm:text-sm font-bold text-[#EEF2FF]">
                      ما قيمة مشتقة الدالة <span dir="ltr" className="font-mono text-[#4D8DFF]">f(x) = 3x²</span> عند{' '}
                      <span dir="ltr" className="font-mono text-[#4D8DFF]">x = 2</span>؟
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {['6', '12', '9'].map((opt, idx) => {
                        const picked = quizAnswer === idx;
                        const isCorrect = idx === 1;
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => handleAnswerMiniQuiz(idx)}
                            className={`h-9 rounded-lg border font-mono text-xs font-bold transition-colors duration-150 cursor-pointer ${
                              picked && isCorrect
                                ? 'border-[#34D399] bg-[#34D399]/20 text-[#34D399]'
                                : picked && !isCorrect
                                ? 'border-[#FB7185] bg-[#FB7185]/20 text-[#FB7185]'
                                : 'border-[#94B3FF]/20 bg-[#070B16] text-[#EEF2FF] hover:border-[#4D8DFF]'
                            }`}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                    {quizAnswer !== null && (
                      <div className="text-[11px] font-semibold">
                        {quizAnswer === 1 ? (
                          <span className="text-[#34D399] inline-flex items-center gap-1">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            إجابة ممتازة! أُضيف 25 XP لسلسلة تفوقك.
                          </span>
                        ) : (
                          <span className="text-[#FB7185]">حاول مرة أخرى: تذكّر أن المشتقة هي 6x.</span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Floating Reaction Emojis */}
                <div className="pointer-events-none absolute inset-0 overflow-hidden">
                  {reactions.map((r) => (
                    <div
                      key={r.id}
                      style={{ left: `${r.xPercent}%` }}
                      className="nb-float-reaction absolute bottom-3 flex items-center gap-1 rounded-lg bg-[#0F172C]/90 border border-[#94B3FF]/25 px-2 py-1 text-xs font-bold text-[#EEF2FF] shadow-md"
                    >
                      <span>{r.emoji}</span>
                      <span>{r.label}</span>
                    </div>
                  ))}
                </div>

                {/* Bottom Canvas Hint */}
                <div className="pointer-events-none absolute bottom-2.5 right-3 left-3 flex items-center justify-between text-[11px] text-[#627399]">
                  <span>ارسم بحرية فوق الشبكة النقطية</span>
                  <span className="font-mono nb-tabular">{strokeCount} ضربة قلم</span>
                </div>
              </div>

              {/* Live Reaction Bar */}
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { emoji: '🔥', label: 'عاش' },
                    { emoji: '💡', label: 'فهمت' },
                    { emoji: '⚡', label: 'حماسي' },
                    { emoji: '👏', label: 'ممتاز' }
                  ].map((btn) => (
                    <button
                      key={btn.label}
                      type="button"
                      onClick={() => triggerReaction(btn.emoji, btn.label)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#94B3FF]/15 bg-[#070B16] px-2.5 text-xs font-semibold text-[#EEF2FF] hover:border-[#4D8DFF]/50 hover:bg-[#172340] transition-colors duration-150 cursor-pointer"
                    >
                      <span>{btn.emoji}</span>
                      <span>{btn.label}</span>
                    </button>
                  ))}
                </div>
                <HashLink
                  to="/room/local"
                  className="text-xs font-bold text-[#4D8DFF] hover:underline no-underline whitespace-nowrap"
                >
                  افتح اللوحة الكاملة ←
                </HashLink>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ======================== INTERACTIVE LEARNING LOOP ======================== */}
      <section className="border-b border-[#94B3FF]/[0.08] bg-[#0A1020]">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
          <div className="mb-8 max-w-2xl space-y-2">
            <div className="text-xs font-bold tracking-wide text-[#F59E0B]">
              نظام تعليمي مصمم للمتعة والتركيز
            </div>
            <h2
              className="text-2xl font-extrabold text-[#EEF2FF] sm:text-3xl"
              style={{ fontFamily: "'Cairo', sans-serif" }}
            >
              ليه الطلاب والمعلمين بيدمنوا الحصة على Nagy Space؟
            </h2>
            <p className="text-sm leading-relaxed text-[#93A4C8]">
              اختر أي خطوة لتشاهد كيف تتحول الحصة الأونلاين من مكالمة مملة إلى تجربة تفاعلية سريعة الإيقاع.
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
            {/* Step Tabs */}
            <div className="lg:col-span-5 grid gap-2.5">
              {LEARNING_LOOP_STEPS.map((item) => {
                const isActive = item.id === activeLoopId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveLoopId(item.id)}
                    className={`flex items-start gap-3.5 rounded-2xl border p-4 text-right transition-colors duration-150 cursor-pointer ${
                      isActive
                        ? 'border-[#4D8DFF] bg-[#131F3D]'
                        : 'border-[#94B3FF]/10 bg-[#0F172C]/70 hover:border-[#94B3FF]/25'
                    }`}
                  >
                    <span
                      className={`font-mono text-sm font-bold nb-tabular mt-0.5 ${
                        isActive ? 'text-[#F59E0B]' : 'text-[#627399]'
                      }`}
                    >
                      {item.step}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                        {item.title}
                      </div>
                      <div className="mt-1 text-xs text-[#93A4C8]">{item.goal}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Spotlight Panel (Goal -> Mechanism -> Outcome) */}
            <div className="lg:col-span-7 rounded-2xl border border-[#94B3FF]/15 bg-[#0F172C] p-6 sm:p-7 space-y-6">
              <div className="flex items-center justify-between border-b border-[#94B3FF]/[0.1] pb-4">
                <div>
                  <span className="font-mono text-xs font-bold text-[#4D8DFF] nb-tabular">
                    الخطوة {activeLoop.step}
                  </span>
                  <h3
                    className="mt-1 text-xl font-extrabold text-[#EEF2FF]"
                    style={{ fontFamily: "'Cairo', sans-serif" }}
                  >
                    {activeLoop.title}
                  </h3>
                </div>
                <HashLink
                  to="/room/local"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2D7DFF]/15 border border-[#4D8DFF]/35 px-3.5 text-xs font-bold text-[#4D8DFF] hover:bg-[#2D7DFF] hover:text-white transition-colors duration-150 no-underline whitespace-nowrap"
                >
                  <span>جرّبها الآن</span>
                  <ArrowLeft className="h-3.5 w-3.5" />
                </HashLink>
              </div>

              <div className="space-y-4">
                <div>
                  <div className="text-xs font-bold text-[#93A4C8]">الهدف التعليمي</div>
                  <p className="mt-1 text-sm text-[#EEF2FF] leading-relaxed">{activeLoop.goal}</p>
                </div>

                <div className="border-t border-[#94B3FF]/[0.08] pt-4">
                  <div className="text-xs font-bold text-[#4D8DFF]">الآلية داخل Nagy Space</div>
                  <p className="mt-1 text-sm text-[#C7D4F0] leading-relaxed">{activeLoop.mechanism}</p>
                </div>

                <div className="border-t border-[#94B3FF]/[0.08] pt-4">
                  <div className="text-xs font-bold text-[#34D399]">النتيجة للطالب والمعلم</div>
                  <p className="mt-1 text-sm text-[#EEF2FF] leading-relaxed">{activeLoop.outcome}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ======================== GEN-Z DUAL TRACKS ======================== */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 border-b border-[#94B3FF]/[0.08]">
        <div className="mb-8 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="text-xs font-bold text-[#4D8DFF]">مبنية للثانوية العامة · الجامعات · الكورسات</div>
            <h2
              className="mt-1 text-2xl font-extrabold text-[#EEF2FF] sm:text-3xl"
              style={{ fontFamily: "'Cairo', sans-serif" }}
            >
              مساران متكاملان للطالب الطموح والمعلم المبدع
            </h2>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          {/* Student Track */}
          <article className="rounded-2xl border border-[#94B3FF]/15 bg-[#0F172C] p-6 sm:p-7 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-[#2D7DFF]/15 text-[#4D8DFF]">
                  <Users className="h-5 w-5" />
                </div>
                <span className="font-mono text-xs font-semibold text-[#93A4C8]">مسار الطالب</span>
              </div>

              <h3 className="text-xl font-extrabold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                مذاكرة تفاعلية تلمّ كل مدرسينك ومجموعاتك في مكان واحد
              </h3>

              <ul className="space-y-2.5 text-sm text-[#93A4C8]">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[#34D399] shrink-0 mt-1" />
                  <span>اشترك مع أكثر من معلم وفي أكثر من مجموعة دراسية بمواعيد واضحة وتنبيهات فورية.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[#34D399] shrink-0 mt-1" />
                  <span>ادخل الحصة المباشرة بكود الغرفة، شارك في الاختبارات السريعة، وتفاعل على السبورة بإذن المعلم.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[#34D399] shrink-0 mt-1" />
                  <span>حمّل لقطات السبورة بصيغة ‎.nboard‎ أو تصفحها للمراجعة السريعة من موبايلك في أي وقت.</span>
                </li>
              </ul>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[#94B3FF]/[0.08]">
              <HashLink
                to={user ? dashboardRoute : '/auth?mode=register&role=student'}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#2D7DFF] px-5 text-xs font-bold text-white hover:bg-[#4D8DFF] transition-colors duration-150 no-underline"
              >
                <span>{user ? 'الانتقال إلى لوحتي' : 'أنشئ حساب طالب مجاناً'}</span>
                <ArrowLeft className="h-3.5 w-3.5" />
              </HashLink>
              <HashLink
                to="/join"
                className="inline-flex h-10 items-center rounded-xl border border-[#94B3FF]/20 px-4 text-xs font-semibold text-[#EEF2FF] hover:bg-[#172340] transition-colors duration-150 no-underline"
              >
                لديّ كود دعوة
              </HashLink>
            </div>
          </article>

          {/* Teacher Track */}
          <article className="rounded-2xl border border-[#F59E0B]/25 bg-[#0F172C] p-6 sm:p-7 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-[#F59E0B]/15 text-[#FBBF24]">
                  <GraduationCap className="h-5 w-5" />
                </div>
                <span className="font-mono text-xs font-semibold text-[#FBBF24]">استوديو المعلم</span>
              </div>

              <h3 className="text-xl font-extrabold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                فصول احترافية، تحكم كامل بالمجموعات، وتقارير بضغطة زر
              </h3>

              <ul className="space-y-2.5 text-sm text-[#93A4C8]">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[#FBBF24] shrink-0 mt-1" />
                  <span>حدد السعة القصوى لكل مجموعة، أيام ومواعيد الحصص، واختر بين القبول التلقائي أو المراجعة عبر واتساب.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[#FBBF24] shrink-0 mt-1" />
                  <span>تحكم كامل في صلاحيات أدوات كل طالب، الكاميرا والميكروفون، وغرفة الانتظار، وتصدير السبورة.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[#FBBF24] shrink-0 mt-1" />
                  <span>تقارير تفصيلية للحضور والدقائق والتفاعلات والاختبارات قابلة للتصدير بصيغة PDF أو CSV.</span>
                </li>
              </ul>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[#94B3FF]/[0.08]">
              <HashLink
                to={user ? dashboardRoute : '/auth?mode=register&role=teacher'}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#F59E0B] px-5 text-xs font-bold text-[#070B16] hover:bg-[#FBBF24] transition-colors duration-150 no-underline"
              >
                <span>{user ? 'دخول لوحة التحكم' : 'سجّل كمعلم وابدأ فصلك'}</span>
                <ArrowLeft className="h-3.5 w-3.5" />
              </HashLink>
              <HashLink
                to="/settings"
                className="inline-flex h-10 items-center rounded-xl border border-[#94B3FF]/20 px-4 text-xs font-semibold text-[#EEF2FF] hover:bg-[#172340] transition-colors duration-150 no-underline"
              >
                فحص الصوت والكاميرا
              </HashLink>
            </div>
          </article>
        </div>
      </section>

      {/* ======================== STUDIO CAPABILITIES ======================== */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="mb-8 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-2xl font-extrabold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              قدرات استوديو متكاملة في كل غرفة
            </h2>
            <p className="mt-1 text-sm text-[#93A4C8]">
              كل أدوات الرسم، الخطوط، المعادلات، والملفات تعمل بسلاسة فائقة على الكمبيوتر والتابلت والموبايل.
            </p>
          </div>
          <HashLink
            to="/room/local"
            className="text-sm font-bold text-[#4D8DFF] hover:underline no-underline whitespace-nowrap"
          >
            افتح السبورة الحرة الآن ←
          </HashLink>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CAPABILITIES.map((cap) => {
            const Icon = cap.icon;
            return (
              <article
                key={cap.title}
                className="rounded-2xl border border-[#94B3FF]/12 bg-[#0F172C] p-5 transition-colors duration-150 hover:border-[#4D8DFF]/45"
              >
                <div className="mb-3 flex items-center justify-between">
                  <div className="grid h-10 w-10 place-items-center rounded-xl bg-[#172340] text-[#4D8DFF]">
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                  <span className="font-mono text-[11px] text-[#627399]">{cap.meta}</span>
                </div>
                <h3 className="text-base font-bold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                  {cap.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-[#93A4C8]">{cap.desc}</p>
              </article>
            );
          })}
        </div>
      </section>

      {/* ======================== FOOTER & FINAL CTA ======================== */}
      <footer className="border-t border-[#94B3FF]/[0.1] bg-[#050811]">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:px-6 md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <BrandLogo size="sm" showWordmark showSubtitle />
            <p className="text-xs text-[#93A4C8]">
              Nagy Space — سبورة تعليمية تفاعلية حديثة لطلاب ومعلمي مصر والوطن العربي.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-[#93A4C8]">
            <HashLink to="/room/local" className="hover:text-[#EEF2FF] no-underline">
              السبورة الحرة
            </HashLink>
            <HashLink to="/join" className="hover:text-[#EEF2FF] no-underline">
              انضمام بكود
            </HashLink>
            <HashLink to="/settings" className="hover:text-[#EEF2FF] no-underline">
              الصوت والكاميرا
            </HashLink>
            <HashLink
              to={user ? dashboardRoute : '/auth'}
              className="rounded-xl bg-[#2D7DFF] px-4 py-2 font-bold text-white hover:bg-[#4D8DFF] transition-colors duration-150 no-underline"
            >
              {user ? 'دخول لوحتي' : 'ابدأ مجاناً'}
            </HashLink>
          </div>
        </div>

        <div className="mx-auto max-w-6xl border-t border-[#94B3FF]/[0.07] px-4 py-4 sm:px-6 text-center sm:text-right text-xs text-[#93A4C8]">
          <span>
            بناء وتصميم{' '}
            <a
              href="https://mr-abdelrhuman-nagy.vercel.app/"
              target="_blank"
              rel="noopener noreferrer"
              dir="ltr"
              className="inline-block font-bold text-[#4D8DFF] hover:text-[#FBBF24] underline decoration-[#4D8DFF]/40 underline-offset-4 transition-colors duration-150"
            >
              Mr. Abdelrhuman Nagy
            </a>
          </span>
        </div>
      </footer>
    </main>
  );
};
