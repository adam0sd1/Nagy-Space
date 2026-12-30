import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, KeyRound, Phone, Save, User as UserIcon } from 'lucide-react';
import { BOARD_ASSETS_BUCKET, supabase } from '../lib/supabase.js';
import { isValidWhatsAppPhone, normalizeWhatsApp } from '../lib/whatsapp';
import { HashLink, navigate } from '../router';
import { useAuth } from '../state/auth';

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
      <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#0f1117] px-4 py-12 text-[#e7e9f0]">
        <div className="mx-auto max-w-3xl text-sm text-[#8b93a7]">جارٍ تحميل بيانات الحساب…</div>
      </main>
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
      else setProfileMsg({ type: 'ok', text: 'تم تحديث الصورة الشخصية بنجاح.' });
    } catch (err: any) {
      setProfileMsg({ type: 'err', text: err?.message || 'تعذر رفع الصورة.' });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    if (whatsappPhone.trim() && !isValidWhatsAppPhone(whatsappPhone)) {
      setProfileMsg({ type: 'err', text: 'يرجى إدخال رقم واتساب صحيح (10 إلى 15 رقماً) أو تركه فارغاً.' });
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
    else setProfileMsg({ type: 'ok', text: 'تم حفظ تعديلات الملف الشخصي.' });
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    if (newPassword.length < 6) {
      setPassMsg({ type: 'err', text: 'كلمة المرور يجب أن لا تقل عن 6 أحرف.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPassMsg({ type: 'err', text: 'كلمتا المرور غير متطابقتين.' });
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
      setPassMsg({ type: 'ok', text: 'تم تحديث كلمة المرور بنجاح.' });
    }
  };

  const roleLabel =
    profile?.role === 'admin' ? 'مدير المنصة' : profile?.role === 'teacher' ? 'معلم' : 'طالب';
  const normalizedPhonePreview = normalizeWhatsApp(whatsappPhone);

  return (
    <main dir="rtl" className="min-h-[calc(100vh-4rem)] bg-[#070B16] px-4 py-10 text-[#EEF2FF] sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-extrabold text-[#EEF2FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
            الحساب الشخصي
          </h1>
          <p className="mt-1 text-sm text-[#93A4C8]">
            إدارة الاسم والصورة الشخصية وكلمة المرور المرتبطة بحسابك في منصة Nagy Space Classroom.
          </p>
        </div>

        {/* Profile Card */}
        <section className="rounded-2xl border border-[#94B3FF]/15 bg-[#0F172C] p-6">
          <div className="mb-6 flex flex-wrap items-center gap-5 border-b border-white/[0.07] pb-6">
            <div className="relative">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={fullName || 'Avatar'}
                  className="h-20 w-20 rounded-2xl object-cover border border-white/15 bg-[#0f1117]"
                />
              ) : (
                <div className="grid h-20 w-20 place-items-center rounded-2xl border border-white/10 bg-[#1f2331] text-[#7aa2ff]">
                  <UserIcon className="h-8 w-8" />
                </div>
              )}
              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={() => fileRef.current?.click()}
                title="تغيير الصورة"
                className="absolute -bottom-2 -left-2 grid h-8 w-8 place-items-center rounded-xl border border-white/15 bg-[#1f2331] text-[#e7e9f0] hover:bg-[#7aa2ff] hover:text-[#0b1020] transition-colors cursor-pointer"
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
              <div className="text-lg font-bold text-[#e7e9f0]">{profile?.full_name || fullName}</div>
              <div className="text-sm text-[#8b93a7]" dir="ltr">
                {profile?.email || user.email}
              </div>
              <div className="text-xs text-[#7aa2ff] font-semibold flex flex-wrap items-center gap-2">
                <span>الدور: {roleLabel}</span>
                {profile?.account_status && profile.account_status !== 'approved' && (
                  <HashLink
                    to="/pending"
                    className="rounded-md border border-[#f2c25b]/35 bg-[#f2c25b]/12 px-2 py-0.5 text-[11px] text-[#f2c25b] no-underline"
                  >
                    حالة الحساب: {profile.account_status === 'pending' ? 'قيد المراجعة' : profile.account_status === 'suspended' ? 'معلّق' : 'مرفوض'}
                  </HashLink>
                )}
                {profile?.created_at && (
                  <span className="text-[#5b6378] font-normal nb-tabular">
                    · عضو منذ {new Date(profile.created_at).toLocaleDateString('ar-EG')}
                  </span>
                )}
              </div>
            </div>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="acc-fullname" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                  الاسم الكامل
                </label>
                <input
                  id="acc-fullname"
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="acc-avatar" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                  رابط الصورة الشخصية (اختياري)
                </label>
                <input
                  id="acc-avatar"
                  type="url"
                  dir="ltr"
                  value={avatarUrl.startsWith('data:') ? '' : avatarUrl}
                  onChange={(e) => setAvatarUrl(e.target.value)}
                  placeholder="https://..."
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="acc-whatsapp" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                  رقم الواتساب {profile?.role === 'teacher' ? '(تظهر للطلاب عند طلب الانضمام)' : '(اختياري)'}
                </label>
                <div className="relative">
                  <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5b6378]" />
                  <input
                    id="acc-whatsapp"
                    type="tel"
                    dir="ltr"
                    value={whatsappPhone}
                    onChange={(e) => setWhatsappPhone(e.target.value)}
                    placeholder="01012345678 أو 201012345678"
                    className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-10 pl-3 text-sm text-[#e7e9f0] placeholder:text-[#5b6378] focus:border-[#7aa2ff] focus:outline-none"
                  />
                </div>
                {normalizedPhonePreview && (
                  <div className="mt-1 text-[11px] text-[#5fd4a0]" dir="ltr">
                    wa.me/{normalizedPhonePreview}
                  </div>
                )}
              </div>

              {profile?.role === 'teacher' && (
                <div className="flex items-center">
                  <label className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0f1117] px-3.5 py-2.5 cursor-pointer">
                    <div>
                      <div className="text-xs font-bold text-[#e7e9f0]">القبول التلقائي للطلاب الجدد</div>
                      <div className="text-[11px] text-[#8b93a7]">
                        عند التفعيل يدخل الطالب المسجل في مجموعتك مباشرة بدون انتظار مراجعة
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoApproveStudents}
                      onChange={(e) => setAutoApproveStudents(e.target.checked)}
                      className="h-4 w-4 accent-[#5fd4a0] shrink-0"
                    />
                  </label>
                </div>
              )}
            </div>

            {profileMsg && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                  profileMsg.type === 'ok'
                    ? 'border-[#5fd4a0]/30 bg-[#5fd4a0]/10 text-[#5fd4a0]'
                    : 'border-[#ff7b7b]/30 bg-[#ff7b7b]/10 text-[#ff7b7b]'
                }`}
              >
                {profileMsg.text}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#2D7DFF] px-5 text-xs font-bold text-white hover:bg-[#4D8DFF] disabled:opacity-50 transition-colors duration-150 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>{savingProfile ? 'جارٍ الحفظ…' : 'حفظ البيانات'}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Password Card */}
        <section className="rounded-2xl border border-[#94B3FF]/15 bg-[#0F172C] p-6">
          <div className="mb-4 flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-[#f2c25b]" />
            <h2 className="text-base font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              تغيير كلمة المرور
            </h2>
          </div>

          <form onSubmit={handleSavePassword} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="acc-pass-new" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                  كلمة المرور الجديدة
                </label>
                <input
                  id="acc-pass-new"
                  type="password"
                  dir="ltr"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="••••••••"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="acc-pass-conf" className="mb-1.5 block text-xs font-semibold text-[#8b93a7]">
                  تأكيد كلمة المرور
                </label>
                <input
                  id="acc-pass-conf"
                  type="password"
                  dir="ltr"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-sm text-[#e7e9f0] focus:border-[#7aa2ff] focus:outline-none"
                />
              </div>
            </div>

            {passMsg && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                  passMsg.type === 'ok'
                    ? 'border-[#5fd4a0]/30 bg-[#5fd4a0]/10 text-[#5fd4a0]'
                    : 'border-[#ff7b7b]/30 bg-[#ff7b7b]/10 text-[#ff7b7b]'
                }`}
              >
                {passMsg.text}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPass}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-[#1f2331] px-5 py-2.5 text-xs font-bold text-[#e7e9f0] hover:bg-[#282d3e] disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-4 w-4 text-[#5fd4a0]" />
                <span>{savingPass ? 'جارٍ التحديث…' : 'تحديث كلمة المرور'}</span>
              </button>
            </div>
          </form>
        </section>
      </div>
    </main>
  );
};
