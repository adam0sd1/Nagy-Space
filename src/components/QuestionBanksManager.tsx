import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Database,
  Edit3,
  FileSpreadsheet,
  FolderPlus,
  Globe,
  Plus,
  Search,
  Sparkles,
  Trash2
} from 'lucide-react';
import { toast } from '../core/dom';
import { bankItemToQuestion, isMissingAssessmentTablesError } from '../lib/assessment-helpers';
import { supabase } from '../lib/supabase.js';
import {
  DIFFICULTY_LABELS,
  QUESTION_TYPE_LABELS,
  type AssessmentQuestion,
  type QuestionBankItemRow,
  type QuestionBankRow
} from '../types/assessment';
import type { ProfileRow } from '../types/classroom';
import { QuestionComposerModal, type ComposerMode } from './QuestionComposerModal';
import { RichMathContent } from './RichMathContent';

export const AssessmentMigrationNotice: React.FC = () => (
  <div className="rounded-2xl border border-[#f2c25b]/35 bg-[#f2c25b]/10 p-5 text-xs text-[#f2c25b] space-y-2">
    <div className="flex items-center gap-2 text-sm font-bold">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span>جداول بنوك الأسئلة والواجبات والاختبار المصغر غير مفعّلة بعد في قاعدة البيانات</span>
    </div>
    <p className="leading-relaxed text-[#e7e9f0]/90">
      لتفعيل بنوك الأسئلة، الواجبات، واختبار الدخول قبل غرفة الانتظار، يرجى تشغيل ملف الترحيل{' '}
      <code dir="ltr" className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-[#f2c25b]">
        supabase/migration_assessments_banks_homework.sql
      </code>{' '}
      في Supabase SQL Editor ثم الضغط على تحديث.
    </p>
  </div>
);

interface QuestionBanksManagerProps {
  isAdmin: boolean;
  currentUserId: string;
  teachers?: ProfileRow[];
}

export const QuestionBanksManager: React.FC<QuestionBanksManagerProps> = ({
  isAdmin,
  currentUserId,
  teachers = []
}) => {
  const [loading, setLoading] = useState(true);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [banks, setBanks] = useState<QuestionBankRow[]>([]);
  const [items, setItems] = useState<QuestionBankItemRow[]>([]);
  const [selectedBankId, setSelectedBankId] = useState<string>('');

  // Create Bank form
  const [showCreateBank, setShowCreateBank] = useState(false);
  const [bankTitle, setBankTitle] = useState('');
  const [bankSubject, setBankSubject] = useState('');
  const [bankGrade, setBankGrade] = useState('');
  const [bankDesc, setBankDesc] = useState('');
  const [bankShared, setBankShared] = useState(false);
  const [bankTeacherId, setBankTeacherId] = useState(currentUserId);
  const [savingBank, setSavingBank] = useState(false);

  // Filter items
  const [itemSearch, setItemSearch] = useState('');
  const [itemTypeFilter, setItemTypeFilter] = useState('all');

  // Composer Modal
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>('manual');
  const [editingItem, setEditingItem] = useState<QuestionBankItemRow | null>(null);

  const teachersById = useMemo(() => new Map(teachers.map((t) => [t.id, t])), [teachers]);

  const loadBanks = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    try {
      const [bRes, iRes] = await Promise.all([
        supabase.from('question_banks').select('*').order('created_at', { ascending: false }),
        supabase.from('question_bank_items').select('*').order('order_index', { ascending: true })
      ]);

      if (isMissingAssessmentTablesError(bRes.error) || isMissingAssessmentTablesError(iRes.error)) {
        setSchemaMissing(true);
        setBanks([]);
        setItems([]);
        return;
      }

      if (bRes.error) throw bRes.error;
      if (iRes.error) throw iRes.error;

      setSchemaMissing(false);
      const bList = (bRes.data || []) as QuestionBankRow[];
      setBanks(bList);
      setItems((iRes.data || []) as QuestionBankItemRow[]);
      setSelectedBankId((prev) => (prev && bList.some((b) => b.id === prev) ? prev : bList[0]?.id || ''));
    } catch (err: any) {
      toast(err?.message || 'تعذر تحميل بنوك الأسئلة', 'err');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBanks();
  }, [loadBanks]);

  const selectedBank = useMemo(
    () => banks.find((b) => b.id === selectedBankId) || null,
    [banks, selectedBankId]
  );

  const canEditSelectedBank = Boolean(
    selectedBank && (isAdmin || selectedBank.teacher_id === currentUserId)
  );

  const itemsCountByBank = useMemo(() => {
    const map = new Map<string, number>();
    for (const i of items) {
      map.set(i.bank_id, (map.get(i.bank_id) || 0) + 1);
    }
    return map;
  }, [items]);

  const visibleItems = useMemo(() => {
    if (!selectedBank) return [];
    const q = itemSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (item.bank_id !== selectedBank.id) return false;
      if (itemTypeFilter !== 'all' && item.question_type !== itemTypeFilter) return false;
      if (q && !item.prompt_text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [itemSearch, itemTypeFilter, items, selectedBank]);

  const handleCreateBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    if (!bankTitle.trim()) {
      toast('أدخل اسم بنك الأسئلة أولاً', 'err');
      return;
    }
    setSavingBank(true);
    const owner = isAdmin && bankTeacherId ? bankTeacherId : currentUserId;
    const { data, error } = await supabase
      .from('question_banks')
      .insert({
        teacher_id: owner,
        title: bankTitle.trim(),
        subject: bankSubject.trim(),
        grade_level: bankGrade.trim(),
        description: bankDesc.trim(),
        is_platform_shared: isAdmin ? bankShared : false
      })
      .select('*')
      .single();
    setSavingBank(false);
    if (error) {
      toast(error.message || 'تعذر إنشاء بنك الأسئلة', 'err');
      return;
    }
    toast('تم إنشاء بنك الأسئلة بنجاح', 'ok');
    setBankTitle('');
    setBankSubject('');
    setBankGrade('');
    setBankDesc('');
    setBankShared(false);
    setShowCreateBank(false);
    await loadBanks();
    if (data?.id) setSelectedBankId(data.id);
  };

  const handleDeleteBank = async (bank: QuestionBankRow) => {
    if (!supabase) return;
    const { error } = await supabase.from('question_banks').delete().eq('id', bank.id);
    if (error) {
      toast(error.message || 'تعذر حذف البنك', 'err');
      return;
    }
    toast(`تم حذف بنك «${bank.title}»`, 'ok');
    await loadBanks();
  };

  const handleSaveQuestionsToBank = async (incoming: AssessmentQuestion[]) => {
    if (!supabase || !selectedBank) return;
    if (editingItem && incoming.length === 1) {
      const q = incoming[0];
      const optionsJson = q.type === 'ordering' ? q.orderingItems || [] : q.options || [];
      const { error } = await supabase
        .from('question_bank_items')
        .update({
          question_type: q.type,
          prompt_text: q.prompt,
          prompt_omml: q.promptOmml || null,
          media_url: q.mediaUrl || null,
          media_type: q.mediaType || null,
          options_json: optionsJson,
          correct_answer_json: q.correctAnswer ?? null,
          explanation: q.explanation || '',
          points: q.points || 1,
          difficulty: q.difficulty || 'medium',
          time_limit_sec: q.timeLimitSec || 30
        })
        .eq('id', editingItem.id);
      if (error) {
        toast(error.message || 'تعذر تحديث السؤال', 'err');
        return;
      }
      toast('تم تحديث السؤال بنجاح', 'ok');
      setEditingItem(null);
      await loadBanks();
      return;
    }

    const baseIndex = itemsCountByBank.get(selectedBank.id) || 0;
    const rows = incoming.map((q, idx) => ({
      bank_id: selectedBank.id,
      teacher_id: selectedBank.teacher_id,
      question_type: q.type,
      prompt_text: q.prompt,
      prompt_omml: q.promptOmml || null,
      media_url: q.mediaUrl || null,
      media_type: q.mediaType || null,
      options_json: q.type === 'ordering' ? q.orderingItems || [] : q.options || [],
      correct_answer_json: q.correctAnswer ?? null,
      explanation: q.explanation || '',
      points: q.points || 1,
      difficulty: q.difficulty || 'medium',
      time_limit_sec: q.timeLimitSec || 30,
      source: q.source || 'manual',
      tags: q.tags || [],
      order_index: baseIndex + idx
    }));

    const { error } = await supabase.from('question_bank_items').insert(rows);
    if (error) {
      toast(error.message || 'تعذر حفظ الأسئلة في البنك', 'err');
      return;
    }
    toast(`تمت إضافة ${rows.length} سؤالاً إلى «${selectedBank.title}»`, 'ok');
    await loadBanks();
  };

  const handleDuplicateItem = async (item: QuestionBankItemRow) => {
    if (!supabase || !selectedBank) return;
    const { error } = await supabase.from('question_bank_items').insert({
      bank_id: item.bank_id,
      teacher_id: selectedBank.teacher_id,
      question_type: item.question_type,
      prompt_text: `${item.prompt_text} (نسخة)`,
      prompt_omml: item.prompt_omml,
      media_url: item.media_url,
      media_type: item.media_type,
      options_json: item.options_json,
      correct_answer_json: item.correct_answer_json,
      explanation: item.explanation,
      points: item.points,
      difficulty: item.difficulty,
      time_limit_sec: item.time_limit_sec,
      source: item.source,
      tags: item.tags,
      order_index: (itemsCountByBank.get(selectedBank.id) || 0) + 1
    });
    if (error) {
      toast(error.message || 'تعذر نسخ السؤال', 'err');
      return;
    }
    toast('تم تكرار السؤال داخل البنك', 'ok');
    await loadBanks();
  };

  const handleDeleteItem = async (id: string) => {
    if (!supabase) return;
    const { error } = await supabase.from('question_bank_items').delete().eq('id', id);
    if (error) {
      toast(error.message || 'تعذر حذف السؤال', 'err');
      return;
    }
    toast('تم حذف السؤال من البنك', 'ok');
    await loadBanks();
  };

  if (schemaMissing) {
    return <AssessmentMigrationNotice />;
  }

  return (
    <div className="space-y-5">
      {/* Header Card */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#161922] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              <Database className="h-5 w-5 text-[#7aa2ff]" />
              <span>{isAdmin ? 'بنوك الأسئلة على مستوى المنصة' : 'بنوك الأسئلة الخاصة بي'}</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#8b93a7]">
              أنشئ بنوكاً منظمة للأسئلة وأعد استخدامها مباشرة في الواجبات واختبارات دخول الحصة (يدعم LaTeX، OMML، صور SVG/PNG/JPEG، الذكاء الاصطناعي، وإكسل كاهوت).
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreateBank((v) => !v)}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#7aa2ff] px-4 text-xs font-bold text-[#0b1020] hover:brightness-110 cursor-pointer whitespace-nowrap"
          >
            <FolderPlus className="h-4 w-4" />
            <span>{showCreateBank ? 'إغلاق النموذج' : 'إنشاء بنك أسئلة جديد'}</span>
          </button>
        </div>

        {showCreateBank && (
          <form onSubmit={handleCreateBank} className="space-y-3 border-t border-white/[0.08] pt-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">اسم البنك *</label>
                <input
                  type="text"
                  required
                  value={bankTitle}
                  onChange={(e) => setBankTitle(e.target.value)}
                  placeholder="مثال: بنك فيزياء الكهربية"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">المادة</label>
                <input
                  type="text"
                  value={bankSubject}
                  onChange={(e) => setBankSubject(e.target.value)}
                  placeholder="الفيزياء / الرياضيات…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">الصف / المرحلة</label>
                <input
                  type="text"
                  value={bankGrade}
                  onChange={(e) => setBankGrade(e.target.value)}
                  placeholder="الثالث الثانوي…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">وصف مختصر</label>
                <input
                  type="text"
                  value={bankDesc}
                  onChange={(e) => setBankDesc(e.target.value)}
                  placeholder="يشمل مسائل الفصل الأول والأسئلة النظرية…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                />
              </div>
              {isAdmin && teachers.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">المالك (المعلم / الإدارة)</label>
                  <select
                    value={bankTeacherId}
                    onChange={(e) => setBankTeacherId(e.target.value)}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                  >
                    <option value={currentUserId}>بنك إدارة المنصة</option>
                    {teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {isAdmin ? (
                <label className="inline-flex items-center gap-2 text-xs text-[#5fd4a0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bankShared}
                    onChange={(e) => setBankShared(e.target.checked)}
                    className="accent-[#5fd4a0]"
                  />
                  <span>مشاركة هذا البنك مع جميع معلمي المنصة</span>
                </label>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={savingBank}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5fd4a0] px-5 text-xs font-bold text-[#071a12] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>{savingBank ? 'جارٍ الإنشاء…' : 'حفظ البنك'}</span>
              </button>
            </div>
          </form>
        )}
      </section>

      {loading ? (
        <div className="h-40 animate-pulse rounded-2xl border border-white/[0.08] bg-[#161922]" />
      ) : banks.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#161922] p-10 text-center space-y-2">
          <Database className="mx-auto h-8 w-8 text-[#5b6378]" />
          <div className="text-sm font-bold text-[#e7e9f0]">لا توجد بنوك أسئلة بعد</div>
          <p className="text-xs text-[#8b93a7]">أنشئ أول بنك أسئلة للبدء في تجميع الأسئلة يدوياً أو بالذكاء الاصطناعي أو عبر إكسل كاهوت.</p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Banks List */}
          <aside className="lg:col-span-4 space-y-2">
            {banks.map((b) => {
              const active = b.id === selectedBankId;
              const qCount = itemsCountByBank.get(b.id) || 0;
              const owner = teachersById.get(b.teacher_id);
              return (
                <div
                  key={b.id}
                  onClick={() => setSelectedBankId(b.id)}
                  className={`rounded-2xl border p-4 cursor-pointer transition-colors space-y-1.5 ${
                    active
                      ? 'border-[#7aa2ff] bg-[#7aa2ff]/12'
                      : 'border-white/[0.08] bg-[#161922] hover:border-white/20'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#e7e9f0]">{b.title}</h3>
                    <span className="font-mono text-xs font-bold text-[#7aa2ff] nb-tabular shrink-0">
                      {qCount} س
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#8b93a7]">
                    {b.subject && <span>{b.subject}</span>}
                    {b.grade_level && <span>· {b.grade_level}</span>}
                    {b.is_platform_shared && (
                      <span className="inline-flex items-center gap-1 text-[#5fd4a0]">
                        <Globe className="h-3 w-3" />
                        <span>مشترك</span>
                      </span>
                    )}
                    {isAdmin && owner && <span>· {owner.full_name}</span>}
                  </div>
                  {b.description && <p className="text-xs text-[#8b93a7] line-clamp-2">{b.description}</p>}
                </div>
              );
            })}
          </aside>

          {/* Selected Bank Questions */}
          <div className="lg:col-span-8 space-y-4">
            {selectedBank && (
              <>
                <div className="rounded-2xl border border-white/[0.08] bg-[#161922] p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-extrabold text-[#e7e9f0]">{selectedBank.title}</h3>
                      <p className="text-xs text-[#8b93a7]">
                        {[selectedBank.subject, selectedBank.grade_level, selectedBank.description]
                          .filter(Boolean)
                          .join(' · ') || 'بنك أسئلة تفاعلي'}
                      </p>
                    </div>
                    {canEditSelectedBank && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteBank(selectedBank)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#ff7b7b]/30 bg-[#ff7b7b]/10 px-2.5 text-xs text-[#ff7b7b] hover:bg-[#ff7b7b]/20 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>حذف البنك</span>
                      </button>
                    )}
                  </div>

                  {canEditSelectedBank && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItem(null);
                          setComposerMode('manual');
                          setComposerOpen(true);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#7aa2ff] px-3.5 text-xs font-bold text-[#0b1020] hover:brightness-110 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>إضافة سؤال يدوي</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItem(null);
                          setComposerMode('ai');
                          setComposerOpen(true);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#7aa2ff]/40 bg-[#7aa2ff]/12 px-3.5 text-xs font-bold text-[#7aa2ff] hover:bg-[#7aa2ff]/20 cursor-pointer"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>توليد بالذكاء الاصطناعي</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItem(null);
                          setComposerMode('kahoot');
                          setComposerOpen(true);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#5fd4a0]/40 bg-[#5fd4a0]/12 px-3.5 text-xs font-bold text-[#5fd4a0] hover:bg-[#5fd4a0]/20 cursor-pointer"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" />
                        <span>استيراد إكسل كاهوت</span>
                      </button>
                    </div>
                  )}

                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b93a7]" />
                      <input
                        type="text"
                        value={itemSearch}
                        onChange={(e) => setItemSearch(e.target.value)}
                        placeholder="ابحث في نص السؤال…"
                        className="h-9 w-full rounded-xl border border-white/10 bg-[#0f1117] pr-9 pl-3 text-xs text-[#e7e9f0]"
                      />
                    </div>
                    <select
                      value={itemTypeFilter}
                      onChange={(e) => setItemTypeFilter(e.target.value)}
                      className="h-9 rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                    >
                      <option value="all">جميع أنواع الأسئلة</option>
                      {Object.entries(QUESTION_TYPE_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {visibleItems.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-white/10 bg-[#161922] p-8 text-center text-xs text-[#8b93a7]">
                    لا توجد أسئلة مطابقة داخل هذا البنك حالياً.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleItems.map((item, idx) => (
                      <article
                        key={item.id}
                        className="rounded-2xl border border-white/[0.08] bg-[#161922] p-4 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-[#7aa2ff] nb-tabular">#{idx + 1}</span>
                            <span className="font-semibold text-[#c5cce0]">{QUESTION_TYPE_LABELS[item.question_type]}</span>
                            <span className="text-[#8b93a7]">· {DIFFICULTY_LABELS[item.difficulty]}</span>
                            <span className="font-bold text-[#f2c25b] nb-tabular">· {item.points} درجة</span>
                          </div>

                          {canEditSelectedBank && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingItem(item);
                                  setComposerMode('manual');
                                  setComposerOpen(true);
                                }}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-[#0f1117] px-2 text-[11px] text-[#c5cce0] hover:border-[#7aa2ff] cursor-pointer"
                              >
                                <Edit3 className="h-3 w-3" />
                                <span>تعديل</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDuplicateItem(item)}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-[#0f1117] px-2 text-[11px] text-[#c5cce0] hover:border-[#5fd4a0] cursor-pointer"
                              >
                                <Copy className="h-3 w-3" />
                                <span>نسخ</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteItem(item.id)}
                                className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 bg-[#0f1117] text-[#8b93a7] hover:text-[#ff7b7b] cursor-pointer"
                                title="حذف"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </div>

                        <RichMathContent
                          text={item.prompt_text}
                          omml={item.prompt_omml}
                          mediaUrl={item.media_url}
                          className="text-sm text-[#e7e9f0]"
                        />

                        {Array.isArray(item.options_json) && item.options_json.length > 0 && item.question_type !== 'ordering' && (
                          <div className="grid gap-1.5 sm:grid-cols-2 pt-1">
                            {item.options_json.map((opt: any, oi: number) => (
                              <div
                                key={opt.id || oi}
                                className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                                  opt.isCorrect
                                    ? 'border-[#5fd4a0]/45 bg-[#5fd4a0]/10 text-[#5fd4a0]'
                                    : 'border-white/[0.06] bg-[#0f1117] text-[#8b93a7]'
                                }`}
                              >
                                <RichMathContent text={opt.text} />
                              </div>
                            ))}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <QuestionComposerModal
        open={composerOpen}
        ownerId={currentUserId}
        initialMode={composerMode}
        editingQuestion={editingItem ? bankItemToQuestion(editingItem) : null}
        enableBankImport={false}
        onClose={() => {
          setComposerOpen(false);
          setEditingItem(null);
        }}
        onAddQuestions={handleSaveQuestionsToBank}
      />
    </div>
  );
};
