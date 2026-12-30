import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, KeyRound, Loader2, Ticket } from 'lucide-react';
import { toast } from '../core/dom';
import { parseCouponRequiredError, translateCouponError } from '../lib/classroom-helpers';
import { supabase } from '../lib/supabase.js';
import { HashLink, navigate } from '../router';
import { useAuth } from '../state/auth';

export const JoinPage: React.FC<{ code?: string }> = ({ code }) => {
  const { user, profile, loading, isConfigured } = useAuth();
  const cleanCode = (code || '').trim().toUpperCase();

  const [manualCode, setManualCode] = useState(cleanCode);
  const [statusMsg, setStatusMsg] = useState('جارٍ التحقق من كود الدعوة والانضمام…');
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

  useEffect(() => {
    setManualCode(cleanCode);
    setCouponGate(null);
    setCouponError('');
    setCouponCode('');
  }, [cleanCode]);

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
      setErrorMsg('لم يتم ضبط مفاتيح الاتصال بـ Supabase بعد.');
      return;
    }

    if (!profile) return;

    if (profile.account_status !== 'approved') {
      navigate('/pending', true);
      return;
    }

    if (profile.role === 'admin') {
      setProcessing(false);
      setErrorMsg('أنت مسجل الدخول بحساب مدير المنصة. روابط الدعوة مخصصة للطلاب والمعلمين.');
      return;
    }

    let cancelled = false;
    (async () => {
      setProcessing(true);
      setErrorMsg('');
      setCouponGate(null);
      setStatusMsg('جارٍ التحقق من الكود وتجهيز دخولك…');

      try {
        if (profile.role === 'teacher') {
          const { data: sess } = await supabase
            .from('sessions')
            .select('room_code')
            .eq('room_code', cleanCode)
            .maybeSingle();
          if (cancelled) return;
          if (sess?.room_code) {
            toast('تم فتح غرفة الحصة', 'ok');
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
            'أنت مسجل الدخول بحساب معلم. روابط الدعوة مخصصة للطلاب للانضمام، أو تأكد أن الحصة/المجموعة تابعة لحسابك.'
          );
          return;
        }

        const { data: part, error: sessErr } = await supabase.rpc('join_session_by_room_code', {
          p_room_code: cleanCode
        });
        if (cancelled) return;

        if (!sessErr) {
          if (part?.status === 'waiting') {
            toast('تم إدخالك غرفة الانتظار بانتظار قبول المعلم', 'ok');
          } else {
            toast('تم الانضمام للحصة بنجاح', 'ok');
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
            toast('تم انضمامك إلى المجموعة بنجاح!', 'ok');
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
            setErrorMsg('كود الدعوة غير صالح أو غير موجود في الحصص أو المجموعات.');
          } else {
            setErrorMsg(grpMsg || 'تعذر الانضمام باستخدام هذا الكود.');
          }
          return;
        }

        setProcessing(false);
        if (errText.includes('already ended')) {
          setErrorMsg('هذه الحصة قد انتهت بالفعل ولا يمكن الانضمام إليها.');
        } else if (errText.includes('not enrolled')) {
          setErrorMsg('هذه الحصة مخصصة لمجموعة لم تنضم إليها بعد.');
        } else if (errText.includes('not permitted')) {
          setErrorMsg('غير مسموح لك بالدخول إلى هذه الحصة.');
        } else {
          setErrorMsg(errText || 'تعذر الانضمام للحصة.');
        }
      } catch (err: any) {
        if (!cancelled) {
          setProcessing(false);
          setErrorMsg(err?.message || 'حدث خطأ أثناء معالجة رابط الدعوة.');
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
      setCouponError('أدخل كود الكوبون أولاً (3 أحرف على الأقل).');
      return;
    }

    setRedeemingCoupon(true);
    setCouponError('');
    const { error } = await supabase.rpc('redeem_payment_coupon', {
      p_code: clean,
      p_target_type: couponGate.targetType,
      p_target_id: couponGate.targetId
    });
    setRedeemingCoupon(false);

    if (error) {
      setCouponError(translateCouponError(error.message));
      return;
    }

    toast('تم تفعيل الكوبون بنجاح! جارٍ إدخالك الآن…', 'ok');
    setCouponCode('');
    setCouponGate(null);
    setRetryTrigger((n) => n + 1);
  };

  return (
    <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#070B16] px-4 py-14 text-[#EEF2FF]">
      <div className="mx-auto max-w-md rounded-2xl border border-[#94B3FF]/15 bg-[#0F172C] p-6 shadow-2xl space-y-5">
        {!cleanCode ? (
          <>
            <div className="text-center space-y-1.5">
              <div className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-[#2D7DFF]/15 text-[#4D8DFF]">
                <KeyRound className="h-5 w-5" />
              </div>
              <h1 className="text-xl font-extrabold" style={{ fontFamily: "'Cairo', sans-serif" }}>
                الانضمام بكود الدعوة
              </h1>
              <p className="text-xs text-[#93A4C8]">أدخل كود الحصة المباشرة أو كود المجموعة للانتقال الفوري.</p>
            </div>

            <form onSubmit={handleManualSubmit} className="space-y-3">
              <input
                type="text"
                dir="ltr"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="ROOM-CODE / GRP-CODE"
                className="nb-tabular h-11 w-full rounded-xl border border-[#94B3FF]/15 bg-[#070B16] px-3.5 text-center font-mono text-sm uppercase tracking-wider text-[#EEF2FF] placeholder:text-[#627399] focus:border-[#4D8DFF] focus:outline-none"
              />
              <button
                type="submit"
                className="h-11 w-full rounded-xl bg-[#2D7DFF] text-xs font-bold text-white hover:bg-[#4D8DFF] transition-colors duration-150 cursor-pointer"
              >
                متابعة الانضمام
              </button>
            </form>
          </>
        ) : processing || loading ? (
          <div className="py-8 text-center space-y-3">
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-[#7aa2ff]" />
            <h1 className="text-lg font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              {statusMsg}
            </h1>
            <p dir="ltr" className="nb-tabular font-mono text-xs text-[#8b93a7]">
              {cleanCode}
            </p>
          </div>
        ) : couponGate ? (
          <div className="space-y-4">
            <div className="text-center space-y-2">
              <div className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-[#f2c25b]/15 text-[#f2c25b]">
                <Ticket className="h-5 w-5" />
              </div>
              <h1 className="text-lg font-bold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                تفعيل كوبون الاشتراك
              </h1>
              <p className="text-xs leading-relaxed text-[#93A4C8]">
                {couponGate.targetType === 'group' ? 'المجموعة' : 'الحصة'}:{' '}
                <strong className="text-[#EEF2FF]">{couponGate.targetTitle}</strong> تتطلب إدخال كود كوبون للدخول.
              </p>
            </div>

            {couponError && (
              <div className="rounded-xl border border-[#ff7b7b]/30 bg-[#ff7b7b]/10 p-3 text-xs text-[#ff7b7b]">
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
                className="nb-tabular h-11 w-full rounded-xl border border-[#94B3FF]/20 bg-[#070B16] px-3.5 text-center font-mono text-sm uppercase tracking-wider text-[#EEF2FF] placeholder:text-[#627399] focus:border-[#f2c25b] focus:outline-none"
              />
              <button
                type="submit"
                disabled={redeemingCoupon}
                className="h-11 w-full rounded-xl bg-[#f2c25b] text-xs font-bold text-[#191205] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {redeemingCoupon ? 'جارٍ التفعيل…' : 'تفعيل الكوبون والمتابعة'}
              </button>
            </form>

            <div className="flex justify-center pt-1">
              <HashLink
                to="/student"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#93A4C8] hover:text-[#EEF2FF] no-underline"
              >
                <ArrowRight className="h-3.5 w-3.5" />
                <span>العودة إلى لوحة الطالب</span>
              </HashLink>
            </div>
          </div>
        ) : errorMsg ? (
          <div className="space-y-4 text-center">
            <div className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-[#ff7b7b]/15 text-[#ff7b7b]">
              <AlertCircle className="h-5 w-5" />
            </div>
            <h1 className="text-lg font-bold" style={{ fontFamily: "'Cairo', sans-serif" }}>
              تعذر إتمام الانضمام
            </h1>
            <p className="text-sm leading-relaxed text-[#8b93a7]">{errorMsg}</p>
            <div className="flex flex-wrap justify-center gap-2.5 pt-2">
              <HashLink
                to={
                  profile?.role === 'admin'
                    ? '/admin'
                    : profile?.role === 'teacher'
                    ? '/teacher'
                    : '/student'
                }
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#7aa2ff] px-4 text-xs font-bold text-[#0b1020] no-underline"
              >
                <ArrowRight className="h-3.5 w-3.5" />
                <span>الذهاب إلى لوحتي</span>
              </HashLink>
              <HashLink
                to="/join"
                className="inline-flex h-9 items-center rounded-xl border border-white/10 bg-[#0f1117] px-4 text-xs font-semibold text-[#e7e9f0] no-underline hover:border-white/25"
              >
                تجربة كود آخر
              </HashLink>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  );
};
