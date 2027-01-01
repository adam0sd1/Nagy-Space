import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, Clock, KeyRound, Loader2, Ticket } from 'lucide-react';
import { toast } from '../core/dom';
import { parseCouponRequiredError, translateCouponError } from '../lib/classroom-helpers';
import { supabase } from '../lib/supabase.js';
import {
  formatArabicCountdown,
  formatArabicSessionDateTime,
  getEarlySessionEntry,
  HashLink,
  navigate,
  type EarlySessionEntry
} from '../router';
import { useAuth } from '../state/auth';

export const JoinPage: React.FC<{ code?: string }> = ({ code }) => {
  const { user, profile, loading, isConfigured } = useAuth();
  const cleanCode = (code || '').trim().toUpperCase();

  const [manualCode, setManualCode] = useState(cleanCode);
  const [statusMsg, setStatusMsg] = useState('بنجهز دخولك يا بطل…');
  const [errorMsg, setErrorMsg] = useState('');
  const [processing, setProcessing] = useState(Boolean(cleanCode));

  const [couponGate, setCouponGate] = useState<{
    targetType: 'group' | 'session';
    targetId: string;
    targetTitle: string;
  } | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [redeemingCoupon, setRedeemingCoupon] = useState(false);
  const [couponError, setCouponError] = useState('');
  const [retryTrigger, setRetryTrigger] = useState(0);
  const [earlyEntry, setEarlyEntry] = useState<(EarlySessionEntry & { title: string }) | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setManualCode(cleanCode);
    setCouponGate(null);
    setCouponError('');
    setCouponCode('');
    setEarlyEntry(null);
  }, [cleanCode]);

  // Tick the countdown while gated, then retry automatically once entry opens.
  useEffect(() => {
    if (!earlyEntry) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [earlyEntry]);

  useEffect(() => {
    if (earlyEntry && nowMs >= earlyEntry.opensAtMs) {
      setEarlyEntry(null);
      setProcessing(true);
      setRetryTrigger((n) => n + 1);
    }
  }, [earlyEntry, nowMs]);

  // Live classes are always allowed: if the teacher starts early (or the
  // schedule moves) while this page is open, re-check and open the gate.
  // Read-only select — still no join request until entry is allowed.
  useEffect(() => {
    if (!earlyEntry || !supabase || !cleanCode) return;
    const client = supabase;
    const id = window.setInterval(() => {
      void (async () => {
        const { data: sessRow } = await client
          .from('sessions')
          .select('title, status, scheduled_at')
          .eq('room_code', cleanCode)
          .maybeSingle();
        if (!sessRow) return;
        const early = getEarlySessionEntry(sessRow.status, sessRow.scheduled_at);
        if (!early) {
          setEarlyEntry(null);
          setProcessing(true);
          setRetryTrigger((n) => n + 1);
        } else if (
          early.scheduledAtMs !== earlyEntry.scheduledAtMs ||
          early.opensAtMs !== earlyEntry.opensAtMs
        ) {
          setEarlyEntry({ ...early, title: sessRow.title || earlyEntry.title });
        }
      })();
    }, 15000);
    return () => window.clearInterval(id);
  }, [earlyEntry, cleanCode]);

  useEffect(() => {
    if (!cleanCode) {
      setProcessing(false);
      return;
    }

    if (loading) return;

    if (!user) {
      const target = `/join/${encodeURIComponent(cleanCode)}`;
      navigate(`/auth?redirect=${encodeURIComponent(target)}`, true);
      return;
    }

    if (!isConfigured || !supabase) {
      setProcessing(false);
      setErrorMsg('الخدمة بتتجهز، جرّب تاني بعد شوية.');
      return;
    }

    if (!profile) return;

    if (profile.account_status !== 'approved') {
      navigate('/pending', true);
      return;
    }

    if (profile.role === 'admin') {
      setProcessing(false);
      setErrorMsg('أنت داخل بحساب الإدارة، وروابط الدعوة دي معمولة للطلاب والمسترين.');
      return;
    }

    let cancelled = false;
    (async () => {
      setProcessing(true);
      setErrorMsg('');
      setCouponGate(null);
      setStatusMsg('بنتأكد من الكود ونجهز مكانك…');

      try {
        if (profile.role === 'teacher') {
          const { data: sess } = await supabase
            .from('sessions')
            .select('room_code')
            .eq('room_code', cleanCode)
            .maybeSingle();
          if (cancelled) return;
          if (sess?.room_code) {
            toast('حصتك اتفتحت، يلا بينا!', 'ok');
            navigate(`/room/${encodeURIComponent(sess.room_code)}`, true);
            return;
          }

          const { data: grp } = await supabase
            .from('groups')
            .select('id')
            .eq('invite_code', cleanCode)
            .maybeSingle();
          if (cancelled) return;
          if (grp?.id) {
            navigate('/teacher', true);
            return;
          }

          setProcessing(false);
          setErrorMsg(
            'أنت داخل بحساب مستر، وروابط الدعوة دي للطلاب. اتأكد إن الحصة أو المجموعة دي بتاعتك.'
          );
          return;
        }

        // Time gate (students only; teachers returned above, live classes
        // are always allowed): entry/waiting opens 15 minutes before
        // scheduled_at. Check BEFORE the join RPC so no join/waiting
        // request is sent for a future class. A missing session row means
        // this may be a group invite code, so fall through to the RPC flow.
        const { data: sessRow, error: sessLookupErr } = await supabase
          .from('sessions')
          .select('title, status, scheduled_at')
          .eq('room_code', cleanCode)
          .maybeSingle();
        if (cancelled) return;
        if (sessLookupErr) {
          setProcessing(false);
          setErrorMsg('مقدرناش نتأكد من موعد الحصة دلوقتي. جرّب تاني بعد شوية.');
          return;
        }
        const early = getEarlySessionEntry(sessRow?.status, sessRow?.scheduled_at);
        if (early) {
          setNowMs(Date.now());
          setEarlyEntry({ ...early, title: sessRow?.title || cleanCode });
          setProcessing(false);
          return;
        }
        setEarlyEntry(null);

        const { data: part, error: sessErr } = await supabase.rpc('join_session_by_room_code', {
          p_room_code: cleanCode
        });
        if (cancelled) return;

        if (!sessErr) {
          if (part?.status === 'waiting') {
            toast('أنت في غرفة الانتظار، المستر هيقبلك حالًا', 'ok');
          } else {
            toast('أهلاً بيك في حصتك يا بطل!', 'ok');
          }
          navigate(`/room/${encodeURIComponent(cleanCode)}`, true);
          return;
        }

        const errText = String(sessErr.message || '');
        const sessCoupon = parseCouponRequiredError(errText);
        if (sessCoupon.required && sessCoupon.targetType && sessCoupon.targetId) {
          setProcessing(false);
          setCouponGate({
            targetType: sessCoupon.targetType,
            targetId: sessCoupon.targetId,
            targetTitle: sessCoupon.targetTitle || cleanCode
          });
          return;
        }

        if (errText.includes('Session room code not found')) {
          const { error: grpErr } = await supabase.rpc('join_group_by_invite_code', {
            p_invite_code: cleanCode
          });
          if (cancelled) return;

          if (!grpErr) {
            toast('أهلاً بيك في مجموعتك يا بطل!', 'ok');
            navigate('/student', true);
            return;
          }

          const grpMsg = String(grpErr.message || '');
          const grpCoupon = parseCouponRequiredError(grpMsg);
          setProcessing(false);
          if (grpCoupon.required && grpCoupon.targetType && grpCoupon.targetId) {
            setCouponGate({
              targetType: grpCoupon.targetType,
              targetId: grpCoupon.targetId,
              targetTitle: grpCoupon.targetTitle || cleanCode
            });
          } else if (grpMsg.includes('Invalid group invite code')) {
            setErrorMsg('الكود ده مش موجود في الحصص أو المجموعات. اتأكد منه وجرّب تاني.');
          } else {
            setErrorMsg('مقدرناش ندخّلك بالكود ده. جرّب تاني بعد شوية، ولو المشكلة فضلت كلّم المستر.');
          }
          return;
        }

        setProcessing(false);
        if (errText.includes('already ended')) {
          setErrorMsg('الحصة دي خلصت خلاص. استنى الحصة الجاية يا بطل.');
        } else if (errText.includes('not enrolled')) {
          setErrorMsg('الحصة دي لمجموعة لسه منضمتش ليها. انضم لمجموعتك الأول.');
        } else if (errText.includes('not permitted')) {
          setErrorMsg('مش مسموح تدخل الحصة دي. لو شايف إن ده غلط، كلّم المستر.');
        } else {
          setErrorMsg('مقدرناش ندخّلك الحصة دلوقتي. جرّب تاني بعد شوية.');
        }
      } catch (err: any) {
        if (!cancelled) {
          setProcessing(false);
          setErrorMsg('حصلت مشكلة صغيرة واحنا بندخّلك. جرّب تاني بعد شوية.');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [cleanCode, isConfigured, loading, profile, user, retryTrigger]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!clean) return;
    navigate(`/join/${encodeURIComponent(clean)}`);
  };

  const handleRedeemCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !couponGate) return;
    const clean = couponCode.trim().toUpperCase();
    if (clean.length < 3) {
      setCouponError('اكتب كود الكوبون الأول (3 حروف على الأقل).');
      return;
    }

    setRedeemingCoupon(true);
    setCouponError('');
    const { data, error } = await supabase.rpc('redeem_payment_coupon', {
      p_code: clean,
      p_target_type: couponGate.targetType,
      p_target_id: couponGate.targetId
    });
    setRedeemingCoupon(false);

    if (error) {
      setCouponError(translateCouponError(error.message));
      return;
    }
    const res = (data || {}) as { partial_pending?: boolean; amount_remaining?: number };
    if (res.partial_pending) {
      setCouponError(
        `اتسجلت دفعة جزئية — لسه باقي ${res.amount_remaining ?? ''} ج.م، والوصول هيتفتح لما تكمل الباقي بكوبون تاني أو المستر يؤكد استلامه.`
      );
      setCouponCode('');
      return;
    }

    toast('الكوبون اتفعّل! بنجهز دخولك…', 'ok');
    setCouponCode('');
    setCouponGate(null);
    setRetryTrigger((n) => n + 1);
  };

  return (
    <main dir="rtl" className="nb-starfield min-h-[calc(100vh-4rem)] bg-[#050A18] px-4 py-14 text-[#F4F7FF]">
      <div className="nb-card mx-auto max-w-md p-6 sm:p-7 space-y-5">
        {!cleanCode ? (
          <>
            <div className="text-center space-y-2">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-[#2E7CF6]/15 text-[#38BDF8]">
                <KeyRound className="h-6 w-6" />
              </div>
              <h1 className="text-2xl font-extrabold" style={{ fontFamily: "'Cairo', sans-serif" }}>
                أهلاً بيك يا بطل! معاك كود؟
              </h1>
              <p className="text-sm leading-relaxed text-[#A8B6D8]">
                اكتب كود حصتك أو مجموعتك، وهنوصّلك لمكانك على طول.
              </p>
            </div>

            <form onSubmit={handleManualSubmit} className="space-y-3">
              <input
                type="text"
                dir="ltr"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="ROOM-CODE / GRP-CODE"
                className="nb-tabular h-12 w-full rounded-xl border border-[#38BDF8]/15 bg-[#050A18] px-3.5 text-center font-mono text-base uppercase tracking-wider text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
              />
              <button
                type="submit"
                className="nb-btn-primary min-h-[52px] w-full text-base cursor-pointer"
              >
                يلا، دخّلني
              </button>
            </form>
          </>
        ) : processing || loading ? (
          <div className="py-8 text-center space-y-3">
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-[#38BDF8]" />
            <h1 className="text-lg font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              {statusMsg}
            </h1>
            <p dir="ltr" className="nb-tabular font-mono text-sm text-[#A8B6D8]">
              {cleanCode}
            </p>
          </div>
        ) : earlyEntry ? (
          <div className="space-y-4 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-[#FBBF24]/15 text-[#FBBF24]">
              <Clock className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              الحصة دي لسه ما بدأتش يا بطل
            </h1>
            <p className="text-sm leading-relaxed text-[#A8B6D8]">
              حصة <strong className="text-[#F4F7FF]">«{earlyEntry.title}»</strong> موعدها:{' '}
              <strong className="nb-tabular text-[#F4F7FF]">
                {formatArabicSessionDateTime(earlyEntry.scheduledAtMs)}
              </strong>
            </p>
            <p className="nb-tabular text-sm leading-relaxed text-[#A8B6D8]">
              الدخول بيفتح قبل الموعد بـ 15 دقيقة — فاضل على فتح الدخول:{' '}
              <strong className="text-[#FBBF24]">
                {formatArabicCountdown(earlyEntry.opensAtMs - nowMs)}
              </strong>
              <br />
              وفاضل على بداية الحصة:{' '}
              <strong className="text-[#F4F7FF]">
                {formatArabicCountdown(earlyEntry.scheduledAtMs - nowMs)}
              </strong>
            </p>
            <p className="text-xs leading-relaxed text-[#7286B3]">
              لسه ما بعتناش أي طلب دخول. سيب الصفحة دي مفتوحة، وأول ما ييجي وقت الدخول هنفتحلك على طول.
            </p>
            <div className="flex justify-center pt-1">
              <HashLink
                to="/student"
                className="nb-btn-primary inline-flex min-h-[44px] items-center gap-1.5 px-4 text-sm no-underline"
              >
                <ArrowRight className="h-4 w-4" />
                <span>ارجع لمساحتي</span>
              </HashLink>
            </div>
          </div>
        ) : couponGate ? (
          <div className="space-y-4">
            <div className="text-center space-y-2">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-[#FBBF24]/15 text-[#FBBF24]">
                <Ticket className="h-6 w-6" />
              </div>
              <h1 className="text-xl font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                خطوة أخيرة يا بطل
              </h1>
              <p className="text-sm leading-relaxed text-[#A8B6D8]">
                {couponGate.targetType === 'group' ? 'مجموعة' : 'حصة'}{' '}
                <strong className="text-[#F4F7FF]">{couponGate.targetTitle}</strong> محتاجة كوبون اشتراك عشان تدخل.
                اكتبه هنا وكمّل على طول.
              </p>
            </div>

            {couponError && (
              <div className="rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm leading-relaxed text-[#FB7185]">
                {couponError}
              </div>
            )}

            <form onSubmit={handleRedeemCoupon} className="space-y-3">
              <input
                type="text"
                dir="ltr"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value)}
                placeholder="NB-XXXXXXXX"
                className="nb-tabular h-12 w-full rounded-xl border border-[#38BDF8]/20 bg-[#050A18] px-3.5 text-center font-mono text-base uppercase tracking-wider text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#FBBF24] focus:outline-none"
              />
              <button
                type="submit"
                disabled={redeemingCoupon}
                className="min-h-[52px] w-full rounded-xl bg-[#FBBF24] text-base font-bold text-[#2A1D05] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {redeemingCoupon ? 'لحظة، بنفعّل الكوبون…' : 'فعّل الكوبون وادخل'}
              </button>
            </form>

            <div className="flex justify-center pt-1">
              <HashLink
                to="/student"
                className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-sm font-semibold text-[#A8B6D8] hover:text-[#F4F7FF] no-underline"
              >
                <ArrowRight className="h-4 w-4" />
                <span>ارجع لمساحتي</span>
              </HashLink>
            </div>
          </div>
        ) : errorMsg ? (
          <div className="space-y-4 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-[#FB7185]/15 text-[#FB7185]">
              <AlertCircle className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              حصلت مشكلة صغيرة
            </h1>
            <p className="text-sm leading-relaxed text-[#A8B6D8]">{errorMsg}</p>
            <div className="flex flex-wrap justify-center gap-2.5 pt-2">
              <HashLink
                to={
                  profile?.role === 'admin'
                    ? '/admin'
                    : profile?.role === 'teacher'
                    ? '/teacher'
                    : '/student'
                }
                className="nb-btn-primary inline-flex min-h-[44px] items-center gap-1.5 px-4 text-sm no-underline"
              >
                <ArrowRight className="h-4 w-4" />
                <span>روح لمساحتي</span>
              </HashLink>
              <HashLink
                to="/join"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-white/10 bg-[#050A18] px-4 text-sm font-semibold text-[#F4F7FF] no-underline hover:border-[#38BDF8]/40"
              >
                جرّب كود تاني
              </HashLink>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  );
};
