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
  <div className="nb-card nb-starfield border-[#FBBF24]/35 p-6 text-center text-xs space-y-2">
    <div className="flex items-center justify-center gap-2 text-sm font-bold text-[#FBBF24]">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span>الميزة دي بتتجهز وهتفتح قريب</span>
    </div>
    <p className="mx-auto max-w-md leading-relaxed text-[#A8B6D8]">
      بنجهّز لك ميدان التدريب ومهمة النهاردة دلوقتي. ارجع بعد شوية وهتلاقيها جاهزة — وفي الوقت ده كمّل حصصك عادي من مساحتك.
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
      toast('معلش، ما قدرناش نحمّل ميدان التدريب دلوقتي — حاول تاني بعد شوية.', 'err');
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
      <section className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              <Database className="h-5 w-5 text-[#2E7CF6]" />
              <span>{isAdmin ? 'ميدان التدريب على مستوى المنصة' : 'ميدان التدريب بتاعي'}</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#A8B6D8]">
              جهّز أسئلتك مرة واحدة وارجع استخدمها في مهمة النهاردة وتحدي أول الحصة — مع معادلات وصور واضحة، أو خلّي اسأل سيجما (Σ) يولّد لك أسئلة جديدة، أو ارفع ملف أسئلة جاهز.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreateBank((v) => !v)}
            className="nb-btn-primary inline-flex h-10 items-center gap-2 px-4 text-xs cursor-pointer whitespace-nowrap"
          >
            <FolderPlus className="h-4 w-4" />
            <span>{showCreateBank ? 'إغلاق النموذج' : 'مجموعة أسئلة جديدة'}</span>
          </button>
        </div>

        {showCreateBank && (
          <form onSubmit={handleCreateBank} className="space-y-3 border-t border-white/[0.08] pt-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">اسم مجموعة الأسئلة *</label>
                <input
                  type="text"
                  required
                  value={bankTitle}
                  onChange={(e) => setBankTitle(e.target.value)}
                  placeholder="مثال: تدريب فيزياء الكهربية"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">المادة</label>
                <input
                  type="text"
                  value={bankSubject}
                  onChange={(e) => setBankSubject(e.target.value)}
                  placeholder="الفيزياء / الرياضيات…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">الصف / المرحلة</label>
                <input
                  type="text"
                  value={bankGrade}
                  onChange={(e) => setBankGrade(e.target.value)}
                  placeholder="الثالث الثانوي…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">وصف مختصر</label>
                <input
                  type="text"
                  value={bankDesc}
                  onChange={(e) => setBankDesc(e.target.value)}
                  placeholder="يشمل مسائل الفصل الأول والأسئلة النظرية…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>
              {isAdmin && teachers.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">المالك (المعلم / الإدارة)</label>
                  <select
                    value={bankTeacherId}
                    onChange={(e) => setBankTeacherId(e.target.value)}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                  >
                    <option value={currentUserId}>مجموعة إدارة المنصة</option>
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
                <label className="inline-flex items-center gap-2 text-xs text-[#34D399] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bankShared}
                    onChange={(e) => setBankShared(e.target.checked)}
                    className="accent-[#34D399]"
                  />
                  <span>مشاركة المجموعة دي مع كل معلمي المنصة</span>
                </label>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={savingBank}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#34D399] px-5 text-xs font-bold text-[#06231A] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>{savingBank ? 'بنجهّزها…' : 'حفظ المجموعة'}</span>
              </button>
            </div>
          </form>
        )}
      </section>

      {loading ? (
        <div className="h-40 animate-pulse rounded-2xl border border-white/[0.08] bg-[#0A1226]" />
      ) : banks.length === 0 ? (
        <div className="nb-card nb-starfield p-10 text-center space-y-2">
          <Database className="mx-auto h-8 w-8 text-[#38BDF8]" />
          <div className="text-sm font-bold text-[#F4F7FF]">ميدان التدريب لسه فاضي — يلا نبدأه</div>
          <p className="text-xs text-[#A8B6D8]">اعمل أول مجموعة أسئلة، وبعدين ضيف أسئلتك بنفسك أو خلّي اسأل سيجما (Σ) يساعدك أو ارفع ملف جاهز.</p>
          <button type="button" onClick={() => setShowCreateBank(true)} className="nb-btn-primary inline-flex h-10 items-center gap-2 px-5 text-xs cursor-pointer"><Plus className="h-4 w-4" /><span>اعمل أول مجموعة أسئلة</span></button>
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
                      ? 'border-[#2E7CF6] bg-[#2E7CF6]/12'
                      : 'border-white/[0.08] bg-[#0A1226] hover:border-white/20'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#F4F7FF]">{b.title}</h3>
                    <span className="font-mono text-xs font-bold text-[#2E7CF6] nb-tabular shrink-0">
                      {qCount} س
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#A8B6D8]">
                    {b.subject && <span>{b.subject}</span>}
                    {b.grade_level && <span>· {b.grade_level}</span>}
                    {b.is_platform_shared && (
                      <span className="inline-flex items-center gap-1 text-[#34D399]">
                        <Globe className="h-3 w-3" />
                        <span>مشترك</span>
                      </span>
                    )}
                    {isAdmin && owner && <span>· {owner.full_name}</span>}
                  </div>
                  {b.description && <p className="text-xs text-[#A8B6D8] line-clamp-2">{b.description}</p>}
                </div>
              );
            })}
          </aside>

          {/* Selected Bank Questions */}
          <div className="lg:col-span-8 space-y-4">
            {selectedBank && (
              <>
                <div className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-extrabold text-[#F4F7FF]">{selectedBank.title}</h3>
                      <p className="text-xs text-[#A8B6D8]">
                        {[selectedBank.subject, selectedBank.grade_level, selectedBank.description]
                          .filter(Boolean)
                          .join(' · ') || 'مجموعة أسئلة للتدريب'}
                      </p>
                    </div>
                    {canEditSelectedBank && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteBank(selectedBank)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/30 bg-[#FB7185]/10 px-2.5 text-xs text-[#FB7185] hover:bg-[#FB7185]/20 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>حذف المجموعة</span>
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
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-3.5 text-xs font-bold text-[#050A18] hover:brightness-110 cursor-pointer"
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
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-3.5 text-xs font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 cursor-pointer"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>اسأل سيجما (Σ) يولّد أسئلة</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItem(null);
                          setComposerMode('kahoot');
                          setComposerOpen(true);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#34D399]/40 bg-[#34D399]/12 px-3.5 text-xs font-bold text-[#34D399] hover:bg-[#34D399]/20 cursor-pointer"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" />
                        <span>رفع ملف أسئلة جاهز</span>
                      </button>
                    </div>
                  )}

                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#A8B6D8]" />
                      <input
                        type="text"
                        value={itemSearch}
                        onChange={(e) => setItemSearch(e.target.value)}
                        placeholder="ابحث في نص السؤال…"
                        className="h-9 w-full rounded-xl border border-white/10 bg-[#050A18] pr-9 pl-3 text-xs text-[#F4F7FF]"
                      />
                    </div>
                    <select
                      value={itemTypeFilter}
                      onChange={(e) => setItemTypeFilter(e.target.value)}
                      className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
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
                  <div className="rounded-2xl border border-dashed border-white/10 bg-[#0A1226] p-8 text-center text-xs text-[#A8B6D8]">
                    مفيش أسئلة مطابقة هنا لسه — جرّب كلمة بحث تانية، أو ضيف أول سؤال من الأزرار اللي فوق.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleItems.map((item, idx) => (
                      <article
                        key={item.id}
                        className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-4 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-[#2E7CF6] nb-tabular">#{idx + 1}</span>
                            <span className="font-semibold text-[#C9D6F5]">{QUESTION_TYPE_LABELS[item.question_type]}</span>
                            <span className="text-[#A8B6D8]">· {DIFFICULTY_LABELS[item.difficulty]}</span>
                            <span className="font-bold text-[#FBBF24] nb-tabular">· {item.points} درجة</span>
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
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-[#050A18] px-2 text-[12px] text-[#C9D6F5] hover:border-[#2E7CF6] cursor-pointer"
                              >
                                <Edit3 className="h-3 w-3" />
                                <span>تعديل</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDuplicateItem(item)}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-[#050A18] px-2 text-[12px] text-[#C9D6F5] hover:border-[#34D399] cursor-pointer"
                              >
                                <Copy className="h-3 w-3" />
                                <span>نسخ</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteItem(item.id)}
                                className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer"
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
                          className="text-sm text-[#F4F7FF]"
                        />

                        {Array.isArray(item.options_json) && item.options_json.length > 0 && item.question_type !== 'ordering' && (
                          <div className="grid gap-1.5 sm:grid-cols-2 pt-1">
                            {item.options_json.map((opt: any, oi: number) => (
                              <div
                                key={opt.id || oi}
                                className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                                  opt.isCorrect
                                    ? 'border-[#34D399]/45 bg-[#34D399]/10 text-[#34D399]'
                                    : 'border-white/[0.06] bg-[#050A18] text-[#A8B6D8]'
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
