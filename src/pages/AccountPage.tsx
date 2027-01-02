import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, KeyRound, Phone, Save, User as UserIcon } from 'lucide-react';
import { BOARD_ASSETS_BUCKET, supabase } from '../lib/supabase.js';
import { isValidWhatsAppPhone, normalizeWhatsApp } from '../lib/whatsapp';
import { HashLink, navigate } from '../router';
import { useAuth } from '../state/auth';
import { StudentFullReportBody } from '../components/StudentFullReport';
import { OrbitShell, OrbitKicker } from '../components/OrbitShell';

async function fileToAvatarWebP(file: File): Promise<Blob> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('تعذر قراءة الصورة'));
    r.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('ملف الصورة غير صالح'));
    im.src = dataUrl;
  });
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const minSide = Math.min(img.naturalWidth || size, img.naturalHeight || size);
  const sx = ((img.naturalWidth || size) - minSide) / 2;
  const sy = ((img.naturalHeight || size) - minSide) / 2;
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('تعذر ضغط الصورة'))),
      'image/webp',
      0.86
    );
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('فشل تحويل الصورة'));
    r.readAsDataURL(blob);
  });
}

export const AccountPage: React.FC = () => {
  const { user, profile, loading, updateProfile, updatePassword } = useAuth();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [fullName, setFullName] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [autoApproveStudents, setAutoApproveStudents] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPass, setSavingPass] = useState(false);
  const [passMsg, setPassMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!loading && !user) {
      navigate('/auth', true);
    }
  }, [loading, user]);

  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name || '');
      setAvatarUrl(profile.avatar_url || '');
      setWhatsappPhone(profile.whatsapp_phone || '');
      setAutoApproveStudents(Boolean(profile.auto_approve_students));
    }
  }, [profile]);

  if (loading || !user) {
    return (
      <OrbitShell>
        <div className="mx-auto max-w-3xl text-sm text-[#A8B6D8]">لحظة، بنجهز بيانات حسابك…</div>
      </OrbitShell>
    );
  }

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingAvatar(true);
    setProfileMsg(null);
    try {
      const webp = await fileToAvatarWebP(file);
      let nextUrl = '';
      if (supabase) {
        const path = `avatars/${user.id}/avatar-${Date.now()}.webp`;
        const { error: upErr } = await supabase.storage
          .from(BOARD_ASSETS_BUCKET)
          .upload(path, webp, { contentType: 'image/webp', upsert: true });
        if (!upErr) {
          const { data } = supabase.storage.from(BOARD_ASSETS_BUCKET).getPublicUrl(path);
          if (data?.publicUrl) nextUrl = data.publicUrl;
        }
      }
      if (!nextUrl) {
        nextUrl = await blobToDataUrl(webp);
      }
      setAvatarUrl(nextUrl);
      const res = await updateProfile({ fullName: fullName || profile?.full_name || 'مستخدم', avatarUrl: nextUrl });
      if (res.error) setProfileMsg({ type: 'err', text: res.error });
      else setProfileMsg({ type: 'ok', text: 'صورتك اتحدثت، شكلك جاهز للرحلة!' });
    } catch (err: any) {
      setProfileMsg({ type: 'err', text: 'مقدرناش نرفع الصورة. جرّب صورة تانية.' });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    if (whatsappPhone.trim() && !isValidWhatsAppPhone(whatsappPhone)) {
      setProfileMsg({ type: 'err', text: 'اكتب رقم واتساب صحيح (من 10 إلى 15 رقمًا) أو سيبه فاضي.' });
      return;
    }
    setSavingProfile(true);
    const res = await updateProfile({
      fullName,
      avatarUrl: avatarUrl.trim() || null,
      whatsappPhone: whatsappPhone.trim() || null,
      ...(profile?.role === 'teacher' ? { autoApproveStudents } : {})
    });
    setSavingProfile(false);
    if (res.error) setProfileMsg({ type: 'err', text: res.error });
    else setProfileMsg({ type: 'ok', text: 'اتحفظت بياناتك!' });
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    if (newPassword.length < 6) {
      setPassMsg({ type: 'err', text: 'كلمة المرور لازم تكون 6 حروف على الأقل.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPassMsg({ type: 'err', text: 'كلمتا المرور مش زي بعض، راجعهم وجرّب تاني.' });
      return;
    }
    setSavingPass(true);
    const res = await updatePassword(newPassword);
    setSavingPass(false);
    if (res.error) {
      setPassMsg({ type: 'err', text: res.error });
    } else {
      setNewPassword('');
      setConfirmPassword('');
      setPassMsg({ type: 'ok', text: 'كلمة المرور اتغيرت، خليك فاكرها.' });
    }
  };

  const roleLabel =
    profile?.role === 'admin' ? 'مدير المنصة' : profile?.role === 'teacher' ? 'معلم' : 'طالب';
  const normalizedPhonePreview = normalizeWhatsApp(whatsappPhone);

  return (
    <OrbitShell>
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <OrbitKicker>محطتك الشخصية في Nagy-Space</OrbitKicker>
          <h1 className="mt-2 text-3xl font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
            أهلاً بيك في حسابك
          </h1>
          <p className="mt-1 text-sm leading-relaxed text-[#A8B6D8]">
            اسمك وصورتك وكلمة مرورك في Nagy-Space — ظبطهم هنا في أي وقت.
          </p>
        </div>

        {/* Profile Card */}
        <section className="nb-card p-6">
          <div className="mb-6 flex flex-wrap items-center gap-5 border-b border-white/[0.07] pb-6">
            <div className="relative">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={fullName || 'Avatar'}
                  className="h-20 w-20 rounded-2xl object-cover border border-white/15 bg-[#050A18]"
                />
              ) : (
                <div className="grid h-20 w-20 place-items-center rounded-2xl border border-white/10 bg-[#101B36] text-[#2E7CF6]">
                  <UserIcon className="h-8 w-8" />
                </div>
              )}
              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={() => fileRef.current?.click()}
                title="تغيير الصورة"
                className="absolute -bottom-3 -left-3 grid h-11 w-11 place-items-center rounded-xl border border-white/15 bg-[#101B36] text-[#F4F7FF] hover:bg-[#2E7CF6] hover:text-white transition-colors cursor-pointer"
              >
                <Camera className="h-4 w-4" />
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarUpload}
                className="hidden"
              />
            </div>

            <div className="space-y-1">
              <div className="text-lg font-bold text-[#F4F7FF]">{profile?.full_name || fullName}</div>
              <div className="text-sm text-[#A8B6D8]" dir="ltr">
                {profile?.email || user.email}
              </div>
              <div className="text-xs text-[#2E7CF6] font-semibold flex flex-wrap items-center gap-2">
                <span>الدور: {roleLabel}</span>
                {profile?.account_status && profile.account_status !== 'approved' && (
                  <HashLink
                    to="/pending"
                    className="inline-flex min-h-[44px] items-center rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/12 px-2.5 text-xs font-bold text-[#FBBF24] no-underline"
                  >
                    حالة الحساب: {profile.account_status === 'pending' ? (profile.role === 'teacher' ? 'طلبك وصل للإدارة' : 'طلبك وصل للمستر') : profile.account_status === 'suspended' ? 'معلّق' : 'مرفوض'}
                  </HashLink>
                )}
                {profile?.created_at && (
                  <span className="text-[#7286B3] font-normal nb-tabular">
                    · عضو منذ {new Date(profile.created_at).toLocaleDateString('ar-EG')}
                  </span>
                )}
              </div>
            </div>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="acc-fullname" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                  اسمك الكامل
                </label>
                <input
                  id="acc-fullname"
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="acc-avatar" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                  رابط صورتك (اختياري)
                </label>
                <input
                  id="acc-avatar"
                  type="url"
                  dir="ltr"
                  value={avatarUrl.startsWith('data:') ? '' : avatarUrl}
                  onChange={(e) => setAvatarUrl(e.target.value)}
                  placeholder="https://..."
                  className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="acc-whatsapp" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                  رقم واتسابك {profile?.role === 'teacher' ? '(طلابك هيشوفوه وهم بيطلبوا الانضمام)' : '(اختياري)'}
                </label>
                <div className="relative">
                  <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7286B3]" />
                  <input
                    id="acc-whatsapp"
                    type="tel"
                    dir="ltr"
                    value={whatsappPhone}
                    onChange={(e) => setWhatsappPhone(e.target.value)}
                    placeholder="01012345678 أو 201012345678"
                    className="nb-tabular h-12 w-full rounded-xl border border-white/10 bg-[#050A18] pr-10 pl-3 text-base text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#38BDF8] focus:outline-none"
                  />
                </div>
                {normalizedPhonePreview && (
                  <div className="mt-1 text-xs text-[#34D399]" dir="ltr">
                    wa.me/{normalizedPhonePreview}
                  </div>
                )}
              </div>

              {profile?.role === 'teacher' && (
                <div className="flex items-center">
                  <label className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#050A18] px-3.5 py-3 cursor-pointer">
                    <div>
                      <div className="text-sm font-bold text-[#F4F7FF]">قبول طلابك الجدد على طول</div>
                      <div className="text-xs leading-relaxed text-[#A8B6D8]">
                        لما تفعّله، طالبك يدخل مجموعتك مباشرة من غير ما يستنى موافقتك
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoApproveStudents}
                      onChange={(e) => setAutoApproveStudents(e.target.checked)}
                      className="h-5 w-5 accent-[#34D399] shrink-0"
                    />
                  </label>
                </div>
              )}
            </div>

            {profileMsg && (
              <div
                className={`rounded-xl border px-3.5 py-3 text-sm leading-relaxed ${
                  profileMsg.type === 'ok'
                    ? 'border-[#34D399]/30 bg-[#34D399]/10 text-[#34D399]'
                    : 'border-[#FB7185]/30 bg-[#FB7185]/10 text-[#FB7185]'
                }`}
              >
                {profileMsg.text}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="nb-btn-primary inline-flex min-h-[48px] items-center gap-2 px-5 text-sm disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>{savingProfile ? 'لحظة، بنحفظ…' : 'احفظ بياناتي'}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Password Card */}
        <section className="nb-card p-6">
          <div className="mb-4 flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-[#FBBF24]" />
            <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              كلمة المرور والأمان
            </h2>
          </div>

          <form onSubmit={handleSavePassword} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="acc-pass-new" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                  كلمة المرور الجديدة
                </label>
                <input
                  id="acc-pass-new"
                  type="password"
                  dir="ltr"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="••••••••"
                  className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="acc-pass-conf" className="mb-1.5 block text-sm font-semibold text-[#A8B6D8]">
                  تأكيد كلمة المرور
                </label>
                <input
                  id="acc-pass-conf"
                  type="password"
                  dir="ltr"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="h-12 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-base text-[#F4F7FF] focus:border-[#38BDF8] focus:outline-none"
                />
              </div>
            </div>

            {passMsg && (
              <div
                className={`rounded-xl border px-3.5 py-3 text-sm leading-relaxed ${
                  passMsg.type === 'ok'
                    ? 'border-[#34D399]/30 bg-[#34D399]/10 text-[#34D399]'
                    : 'border-[#FB7185]/30 bg-[#FB7185]/10 text-[#FB7185]'
                }`}
              >
                {passMsg.text}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPass}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/15 bg-[#101B36] px-5 text-sm font-bold text-[#F4F7FF] disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-4 w-4 text-[#34D399]" />
                <span>{savingPass ? 'لحظة، بنحدّث…' : 'غيّر كلمة المرور'}</span>
              </button>
            </div>
          </form>
        </section>
        {profile?.role === 'student' && (
          <section className="nb-card p-6">
            <h2 className="mb-4 text-lg font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>تقريري المفصل</h2>
            <StudentFullReportBody />
          </section>
        )}
      </div>
    </OrbitShell>
  );
};
