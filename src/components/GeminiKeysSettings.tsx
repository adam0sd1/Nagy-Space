import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock3,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { supabase } from '../lib/supabase.js';

export interface StoredGeminiKeyMeta {
  id: string;
  label: string;
  masked: string;
  position: number;
  is_enabled: boolean;
  cooldown_until: string | null;
  last_error_kind: string | null;
  last_used_at: string | null;
  last_success_at: string | null;
  failure_count: number;
  success_count: number;
  created_at: string;
  updated_at: string;
}

async function keysApi(
  scope: 'own' | 'admin',
  method: string,
  body?: Record<string, unknown>
): Promise<any> {
  if (!supabase) throw new Error('Σ الخدمة مش مهيأة دلوقتي.');
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error('Σ سجّل دخولك الأول.');
  const res = await fetch(scope === 'admin' ? '/api/gemini/admin-keys' : '/api/gemini/keys', {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Σ مقدرناش نكمل العملية دلوقتي، جرّب تاني.'
    );
  }
  return json;
}

function keyStatus(k: StoredGeminiKeyMeta): { label: string; cls: string } {
  if (!k.is_enabled) return { label: 'موقوف', cls: 'text-[#A8B6D8]' };
  if (k.cooldown_until && Date.parse(k.cooldown_until) > Date.now()) {
    const mins = Math.max(1, Math.ceil((Date.parse(k.cooldown_until) - Date.now()) / 60000));
    return { label: `خلصت حصته — راجع بعد ~${mins} دقيقة`, cls: 'text-[#FBBF24]' };
  }
  if (k.last_error_kind === 'invalid_key') return { label: 'مفتاح غير صالح', cls: 'text-[#FB7185]' };
  if (k.last_error_kind === 'permission') return { label: 'مشكلة صلاحيات', cls: 'text-[#FB7185]' };
  return { label: 'جاهز', cls: 'text-[#34D399]' };
}

/**
 * Manage stored Gemini keys.
 * scope="own": teacher/student/admin own keys (Settings page).
 * scope="admin": shared trial pool for all students/teachers (Admin page).
 * Keys are sent once over HTTPS, encrypted server-side, and only ever shown
 * masked afterwards.
 */
export const GeminiKeysSettings: React.FC<{ scope?: 'own' | 'admin' }> = ({ scope = 'own' }) => {
  const [keys, setKeys] = useState<StoredGeminiKeyMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [label, setLabel] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [encryptionConfigured, setEncryptionConfigured] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const json = await keysApi(scope, 'GET');
      setKeys(Array.isArray(json.keys) ? json.keys : []);
      setEncryptionConfigured(json.encryptionConfigured !== false);
      setErr('');
    } catch (e: any) {
      setErr(e?.message || 'Σ مقدرناش نجيب مفاتيحك دلوقتي.');
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<any>, successMsg: string) => {
    if (busy) return;
    setBusy(true);
    setMsg('');
    setErr('');
    try {
      const json = await fn();
      if (Array.isArray(json?.keys)) setKeys(json.keys);
      setMsg(successMsg);
    } catch (e: any) {
      setErr(e?.message || 'Σ مقدرناش نكمل العملية دلوقتي، جرّب تاني.');
    } finally {
      setBusy(false);
    }
  };

  const addKeys = () => {
    if (!draft.trim()) {
      setErr('Σ الصق مفتاح Gemini واحد على الأقل — وتقدر تلصق كذا مفتاح كل واحد في سطر.');
      return;
    }
    void run(async () => {
      const json = await keysApi(scope, 'POST', { keys: draft, label });
      setDraft('');
      setLabel('');
      return json;
    }, 'تم حفظ المفاتيح مشفرة ✅ هتشتغل بالترتيب، ولما واحد تخلص حصته اللي بعده يشتغل على طول.');
  };

  const move = (index: number, dir: -1 | 1) => {
    const next = [...keys];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setKeys(next);
    void run(() => keysApi(scope, 'PATCH', { action: 'reorder', ids: next.map((k) => k.id) }), 'تم تغيير ترتيب المفاتيح.');
  };

  const isAdmin = scope === 'admin';

  return (
    <section className="nb-card p-5 space-y-4">
      <div className="flex items-start gap-2.5">
        <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-[#FBBF24]" />
        <div>
          <h2 className="text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
            {isAdmin ? 'مفاتيح التجربة العامة لسيجما (Σ)' : 'مفاتيح سيجما (Σ) بتاعتي'}
          </h2>
          <p className="text-sm leading-relaxed text-[#A8B6D8]">
            {isAdmin
              ? 'دي مفاتيح Gemini المشتركة اللي كل الطلاب والمعلمين بيجربوا بيها مميزات الذكاء الاصطناعي الأول. لما تخلص حصتها، كل واحد يكمل بمفاتيحه الخاصة، ولو معندوش مفاتيح هيظهر له طلب يدخّل مفاتيحه.'
              : 'ضيف مفاتيح Gemini بتاعتك عشان مميزات الذكاء الاصطناعي تشتغل بيها. الأول بنستخدم مفاتيح التجربة بتاعة المنصة، ولما تخلص نكمل بمفاتيحك بالترتيب — ولو مفتاح خلصت حصته، اللي بعده يشتغل على طول.'}
          </p>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-[#A8B6D8]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#34D399]" />
            المفاتيح بتتحفظ مشفرة على الخادم، ومحدش يقدر يشوفها — حتى انت هتشوف آخر 4 أرقام بس بعد الحفظ.
          </p>
        </div>
      </div>

      {encryptionConfigured === false && (
        <div className="rounded-xl border border-[#FBBF24]/30 bg-[#FBBF24]/10 p-3.5 text-sm text-[#FBBF24]">
          حفظ المفاتيح لسه مش مهيأ على الخادم. {isAdmin ? 'ضيف GEMINI_KEYS_ENCRYPTION_SECRET في Vercel وSupabase بنفس القيمة.' : 'كلّم مدير المنصة.'}
        </div>
      )}
      {msg && (
        <div className="rounded-xl border border-[#34D399]/30 bg-[#34D399]/10 p-3.5 text-sm text-[#34D399]">{msg}</div>
      )}
      {err && (
        <div className="rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 p-3.5 text-sm text-[#FB7185]">{err}</div>
      )}

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-[#A8B6D8]">
          <Loader2 className="h-4 w-4 animate-spin" /> لحظة، بنجيب المفاتيح…
        </p>
      ) : keys.length === 0 ? (
        <p className="text-sm text-[#A8B6D8]">
          {isAdmin
            ? 'لسه مفيش مفاتيح تجربة عامة. ضيف مفاتيح تحت عشان الطلاب والمعلمين يجربوا الذكاء الاصطناعي.'
            : 'لسه ما ضفتش مفاتيح. هتشتغل بمفاتيح تجربة المنصة لحد ما تخلص، وبعدها هيطلب منك تدخّل مفاتيحك.'}
        </p>
      ) : (
        <ul className="space-y-2.5">
          {keys.map((k, i) => {
            const status = keyStatus(k);
            return (
              <li
                key={k.id}
                className="flex flex-wrap items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#0A1226] p-3.5"
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#101B36] font-bold text-[#38BDF8]">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-[#F4F7FF]">{k.label || `مفتاح ${i + 1}`}</span>
                    <span dir="ltr" className="font-mono text-sm text-[#A8B6D8]">{k.masked}</span>
                    <span className={`inline-flex items-center gap-1 text-xs font-bold ${status.cls}`}>
                      {status.label === 'جاهز' ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <Clock3 className="h-3.5 w-3.5" />
                      )}
                      {status.label}
                    </span>
                  </div>
                  <div className="text-xs text-[#7286B3]">
                    نجح {k.success_count} مرة · فشل {k.failure_count} مرة
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy || i === 0}
                    onClick={() => move(i, -1)}
                    title="قدّم المفتاح ده في الترتيب"
                    aria-label="قدّم المفتاح في الترتيب"
                    className="grid h-11 w-11 place-items-center rounded-lg border border-white/10 bg-[#101B36] text-[#A8B6D8] disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={busy || i === keys.length - 1}
                    onClick={() => move(i, 1)}
                    title="أخّر المفتاح ده في الترتيب"
                    aria-label="أخّر المفتاح في الترتيب"
                    className="grid h-11 w-11 place-items-center rounded-lg border border-white/10 bg-[#101B36] text-[#A8B6D8] disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowDown className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => keysApi(scope, 'PATCH', { action: 'set_enabled', id: k.id, enabled: !k.is_enabled }),
                        k.is_enabled ? 'تم إيقاف المفتاح.' : 'تم تشغيل المفتاح.'
                      )
                    }
                    className="min-h-[44px] rounded-lg border border-white/10 bg-[#101B36] px-3 text-xs font-bold text-[#F4F7FF] disabled:opacity-50 cursor-pointer"
                  >
                    {k.is_enabled ? 'إيقاف' : 'تشغيل'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm('متأكد إنك عايز تحذف المفتاح ده؟')) return;
                      void run(() => keysApi(scope, 'DELETE', { id: k.id }), 'تم حذف المفتاح.');
                    }}
                    title="حذف المفتاح"
                    aria-label="حذف المفتاح"
                    className="grid h-11 w-11 place-items-center rounded-lg border border-[#FB7185]/40 bg-[#FB7185]/10 text-[#FB7185] disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#050A18] p-4">
        <label htmlFor={`gemini-keys-${scope}`} className="flex items-center gap-2 font-bold text-[#F4F7FF]">
          <KeyRound className="h-4 w-4 text-[#38BDF8]" />
          {isAdmin ? 'ضيف مفاتيح تجربة عامة' : 'ضيف مفاتيحك'}
        </label>
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="اسم اختياري للمفتاح (مثلًا: حسابي الأساسي)"
          className="h-12 w-full rounded-xl border border-white/10 bg-[#0A1226] px-3 text-base text-[#F4F7FF] placeholder:text-[#A8B6D8]/50 focus:border-[#38BDF8] focus:outline-none"
        />
        <textarea
          id={`gemini-keys-${scope}`}
          dir="ltr"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          rows={3}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={'AIza...\nAIza... (مفتاح في كل سطر لو عايز تضيف كذا مفتاح)'}
          className="w-full rounded-xl border border-white/10 bg-[#0A1226] px-3 py-2.5 font-mono text-sm text-[#F4F7FF] placeholder:text-[#A8B6D8]/50 focus:border-[#38BDF8] focus:outline-none"
        />
        <button
          type="button"
          disabled={busy || !draft.trim()}
          onClick={addKeys}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2E7CF6] px-6 text-sm font-bold text-white disabled:opacity-50 cursor-pointer"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          حفظ المفاتيح مشفرة
        </button>
        <p className="text-xs leading-relaxed text-[#A8B6D8]">
          هات مفتاح مجاني من{' '}
          <a
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-[#38BDF8] underline"
          >
            Google AI Studio — API Keys
          </a>{' '}
          واضغط Create API key، وانسخ المفتاح والصقه هنا. كل مفتاح من حساب/مشروع مختلف له حصته الخاصة،
          فكل ما تضيف مفاتيح أكتر الذكاء الاصطناعي يشتغل معاك أطول.
        </p>
      </div>
    </section>
  );
};
