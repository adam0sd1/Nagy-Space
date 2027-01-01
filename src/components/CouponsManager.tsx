import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Ticket,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X
} from 'lucide-react';
import { toast } from '../core/dom';
import { formatArDateTime } from '../features/reports-export';
import { copyToClipboard } from '../lib/classroom-helpers';
import {
  downloadCouponsExcelTemplate,
  exportCouponsToExcel,
  generateRandomCouponCode,
  parseCouponsExcelFile,
  type ParsedExcelCouponRow
} from '../lib/coupons-excel';
import { supabase } from '../lib/supabase.js';
import type {
  CouponRedemptionRow,
  CouponRow,
  GroupRow,
  ProfileRow,
  SessionRow
} from '../types/classroom';

interface CouponsManagerProps {
  isAdmin: boolean;
  currentUserId: string;
  teachers?: ProfileRow[];
  groups: GroupRow[];
  sessions: SessionRow[];
  students: ProfileRow[];
  coupons: CouponRow[];
  redemptions: CouponRedemptionRow[];
  onReload: () => Promise<void>;
  tablesUnavailable?: boolean;
  tablesError?: string | null;
}

function generateCouponCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = (len: number) => {
    let out = '';
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  };
  return `NB-${part(4)}-${part(4)}`;
}

export const CouponsManager: React.FC<CouponsManagerProps> = ({
  isAdmin,
  currentUserId,
  teachers = [],
  groups,
  sessions,
  students,
  coupons,
  redemptions,
  onReload,
  tablesUnavailable = false,
  tablesError = null
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'exhausted' | 'disabled'>('all');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'general' | 'group' | 'session'>('all');
  const [showCreateForm, setShowCreateForm] = useState(false);

  // Create form state
  const [code, setCode] = useState(() => generateCouponCode());
  const [title, setTitle] = useState('');
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>(isAdmin ? '' : currentUserId);
  const [platformWide, setPlatformWide] = useState(false);
  const [scopeType, setScopeType] = useState<'all' | 'group' | 'session'>('all');
  const [groupId, setGroupId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [studentMode, setStudentMode] = useState<'any' | 'specific'>('any');
  const [targetStudentId, setTargetStudentId] = useState('');
  const [usageMode, setUsageMode] = useState<'single' | 'multi'>('single');
  const [maxUses, setMaxUses] = useState('10');
  const [discountType, setDiscountType] = useState<'full' | 'percent' | 'fixed'>('full');
  const [discountValue, setDiscountValue] = useState('100');
  const [grantedSessionsCount, setGrantedSessionsCount] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CouponRow | null>(null);

  // Batch & Excel creation state
  const [showBatchPanel, setShowBatchPanel] = useState(false);
  const [batchTab, setBatchTab] = useState<'generate' | 'import'>('generate');
  const [batchCount, setBatchCount] = useState('20');
  const [batchPrefix, setBatchPrefix] = useState('NB');
  const [batchTitle, setBatchTitle] = useState('');
  const [batchTeacherId, setBatchTeacherId] = useState<string>(isAdmin ? '' : currentUserId);
  const [batchPlatformWide, setBatchPlatformWide] = useState(false);
  const [batchScopeType, setBatchScopeType] = useState<'all' | 'group' | 'session'>('all');
  const [batchGroupId, setBatchGroupId] = useState('');
  const [batchSessionId, setBatchSessionId] = useState('');
  const [batchStudentMode, setBatchStudentMode] = useState<'any' | 'specific'>('any');
  const [batchTargetStudentId, setBatchTargetStudentId] = useState('');
  const [batchUsageMode, setBatchUsageMode] = useState<'single' | 'multi'>('single');
  const [batchMaxUses, setBatchMaxUses] = useState('5');
  const [batchDiscountType, setBatchDiscountType] = useState<'full' | 'percent' | 'fixed'>('full');
  const [batchDiscountValue, setBatchDiscountValue] = useState('100');
  const [batchGrantedSessions, setBatchGrantedSessions] = useState('');
  const [batchExpiresAt, setBatchExpiresAt] = useState('');
  const [batchNotes, setBatchNotes] = useState('');
  const [batchAutoDownloadExcel, setBatchAutoDownloadExcel] = useState(true);
  const [batchCreating, setBatchCreating] = useState(false);
  const [lastBatchDownload, setLastBatchDownload] = useState<CouponRow[] | null>(null);

  // Excel import state
  const [excelAutoGenerateCodes, setExcelAutoGenerateCodes] = useState(true);
  const [excelDefaultTeacherId, setExcelDefaultTeacherId] = useState<string>(isAdmin ? '' : currentUserId);
  const [excelPlatformWide, setExcelPlatformWide] = useState(false);
  const [revenuePeriod, setRevenuePeriod] = useState<'all' | 'month' | '30d'>('all');
  const [excelFileName, setExcelFileName] = useState('');
  const [excelParsedRows, setExcelParsedRows] = useState<ParsedExcelCouponRow[]>([]);
  const [excelParsing, setExcelParsing] = useState(false);
  const [excelImporting, setExcelImporting] = useState(false);

  const teacherMap = useMemo(() => new Map(teachers.map((t) => [t.id, t])), [teachers]);
  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const sessionMap = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const studentMap = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const couponMap = useMemo(() => new Map(coupons.map((c) => [c.id, c])), [coupons]);

  const excelMaps = useMemo(
    () => ({
      teachersById: teacherMap,
      groupsById: groupMap,
      sessionsById: sessionMap,
      studentsById: studentMap
    }),
    [teacherMap, groupMap, sessionMap, studentMap]
  );

  const batchTeacherFilter = isAdmin ? batchTeacherId : currentUserId;
  const batchAvailableGroups = useMemo(() => {
    if (!batchTeacherFilter) return groups;
    return groups.filter((g) => g.teacher_id === batchTeacherFilter);
  }, [groups, batchTeacherFilter]);

  const batchAvailableSessions = useMemo(() => {
    if (!batchTeacherFilter) return sessions;
    return sessions.filter((s) => s.teacher_id === batchTeacherFilter);
  }, [sessions, batchTeacherFilter]);

  const effectiveTeacherFilter = isAdmin ? selectedTeacherId : currentUserId;

  const availableGroups = useMemo(() => {
    if (!effectiveTeacherFilter) return groups;
    return groups.filter((g) => g.teacher_id === effectiveTeacherFilter);
  }, [groups, effectiveTeacherFilter]);

  const availableSessions = useMemo(() => {
    if (!effectiveTeacherFilter) return sessions;
    return sessions.filter((s) => s.teacher_id === effectiveTeacherFilter);
  }, [sessions, effectiveTeacherFilter]);

  const filteredCoupons = useMemo(() => {
    const q = search.trim().toLowerCase();
    return coupons.filter((c) => {
      const isExhausted = c.used_count >= c.max_uses;
      const isExpired = !!c.expires_at && new Date(c.expires_at).getTime() <= Date.now();

      if (statusFilter === 'active' && (!c.is_active || isExhausted || isExpired)) return false;
      if (statusFilter === 'exhausted' && !isExhausted && !isExpired) return false;
      if (statusFilter === 'disabled' && c.is_active) return false;

      if (scopeFilter === 'general' && c.scope_type !== 'all') return false;
      if (scopeFilter === 'group' && c.scope_type !== 'group') return false;
      if (scopeFilter === 'session' && c.scope_type !== 'session') return false;

      if (q) {
        const gName = c.group_id ? groupMap.get(c.group_id)?.name || '' : '';
        const sTitle = c.session_id ? sessionMap.get(c.session_id)?.title || '' : '';
        const stName = c.target_student_id ? studentMap.get(c.target_student_id)?.full_name || '' : '';
        const tName = c.teacher_id ? teacherMap.get(c.teacher_id)?.full_name || '' : '';
        const match =
          c.code.toLowerCase().includes(q) ||
          (c.title || '').toLowerCase().includes(q) ||
          gName.toLowerCase().includes(q) ||
          sTitle.toLowerCase().includes(q) ||
          stName.toLowerCase().includes(q) ||
          tName.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [coupons, search, statusFilter, scopeFilter, groupMap, sessionMap, studentMap, teacherMap]);

  const stats = useMemo(() => {
    let activeCount = 0;
    let totalUsed = 0;
    for (const c of coupons) {
      totalUsed += c.used_count || 0;
      const expired = !!c.expires_at && new Date(c.expires_at).getTime() <= Date.now();
      if (c.is_active && !expired && c.used_count < c.max_uses) activeCount++;
    }
    const totalDiscount = redemptions.reduce((acc, r) => acc + Number(r.discount_applied || 0), 0);
    return {
      total: coupons.length,
      active: activeCount,
      used: totalUsed,
      discountTotal: Math.round(totalDiscount)
    };
  }, [coupons, redemptions]);

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const cleanCode = code.trim().toUpperCase();
    if (cleanCode.length < 3) {
      toast('كود الكوبون يجب أن يكون 3 أحرف على الأقل', 'err');
      return;
    }
    if (scopeType === 'group' && !groupId) {
      toast('اختر المجموعة المستهدفة للكوبون', 'err');
      return;
    }
    if (scopeType === 'session' && !sessionId) {
      toast('اختر الحصة المستهدفة للكوبون', 'err');
      return;
    }
    if (studentMode === 'specific' && !targetStudentId) {
      toast('اختر الطالب المخصص للكوبون', 'err');
      return;
    }
    if (isAdmin && scopeType === 'all' && !selectedTeacherId && !platformWide) {
      toast('اختر المعلم المالك للكوبون العام، أو فعّل «عام على المنصة كلها» لو قصدك فعلاً', 'err');
      return;
    }

    const resolvedMaxUses = usageMode === 'single' ? 1 : Math.max(1, Number(maxUses) || 1);
    const resolvedDiscountVal =
      discountType === 'full' ? 100 : Math.max(0, Number(discountValue) || 0);

    let resolvedTeacherId: string | null = isAdmin ? (platformWide && scopeType === 'all' ? null : selectedTeacherId || null) : currentUserId;
    if (scopeType === 'group' && groupId) {
      resolvedTeacherId = groupMap.get(groupId)?.teacher_id || resolvedTeacherId;
    } else if (scopeType === 'session' && sessionId) {
      resolvedTeacherId = sessionMap.get(sessionId)?.teacher_id || resolvedTeacherId;
    }

    const parsedGrantedSessions =
      scopeType !== 'session' && grantedSessionsCount.trim() !== ''
        ? Math.max(1, Number(grantedSessionsCount) || 1)
        : null;

    setCreating(true);
    try {
      const baseInsert = {
        code: cleanCode,
        title: title.trim() || (discountType === 'full' ? 'كوبون اشتراك كامل' : 'كوبون خصم'),
        created_by: currentUserId,
        teacher_id: resolvedTeacherId,
        scope_type: scopeType,
        group_id: scopeType === 'group' ? groupId : null,
        session_id: scopeType === 'session' ? sessionId : null,
        target_student_id: studentMode === 'specific' ? targetStudentId : null,
        discount_type: discountType,
        discount_value: resolvedDiscountVal,
        max_uses: resolvedMaxUses,
        used_count: 0,
        is_active: true,
        expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
        notes: notes.trim() || null,
        is_platform_wide: isAdmin && platformWide && scopeType === 'all'
      };

      let { error } = await supabase.from('coupons').insert({
        ...baseInsert,
        granted_sessions_count: parsedGrantedSessions
      });

      if (error && /granted_sessions_count|is_platform_wide/.test(String(error.message || '').toLowerCase())) {
        const { is_platform_wide: _pw, ...legacyInsert } = baseInsert as Record<string, unknown>;
        const retry = await supabase.from('coupons').insert(legacyInsert);
        error = retry.error;
      }

      if (error) throw error;
      toast(`تم إنشاء الكوبون ${cleanCode} بنجاح`, 'ok');
      setCode(generateCouponCode());
      setTitle('');
      setGrantedSessionsCount('');
      setNotes('');
      setShowCreateForm(false);
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'تعذر إنشاء الكوبون', 'err');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (coupon: CouponRow) => {
    if (!supabase) return;
    setBusyId(coupon.id);
    try {
      const { error } = await supabase
        .from('coupons')
        .update({ is_active: !coupon.is_active })
        .eq('id', coupon.id);
      if (error) throw error;
      toast(coupon.is_active ? 'تم تعطيل الكوبون' : 'تم تفعيل الكوبون', 'ok');
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'تعذر تحديث حالة الكوبون', 'err');
    } finally {
      setBusyId(null);
    }
  };

  const insertCouponsBatch = async (
    rows: Array<Record<string, any>>,
    includeGrantedSessions: boolean
  ): Promise<CouponRow[]> => {
    if (!supabase || rows.length === 0) return [];
    const created: CouponRow[] = [];
    const chunkSize = 100;
    let stripGranted = !includeGrantedSessions;

    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize).map((r) => {
        if (!stripGranted) return r;
        const { granted_sessions_count: _g, is_platform_wide: _pw, ...rest } = r;
        return rest;
      });
      let res = await supabase.from('coupons').insert(chunk).select('*');
      if (
        res.error &&
        /granted_sessions_count|is_platform_wide/.test(String(res.error.message || '').toLowerCase())
      ) {
        stripGranted = true;
        const strippedChunk = chunk.map(({ granted_sessions_count: _g, is_platform_wide: _pw, ...rest }) => rest);
        res = await supabase.from('coupons').insert(strippedChunk).select('*');
      }
      if (res.error) throw res.error;
      if (Array.isArray(res.data)) {
        created.push(...(res.data as CouponRow[]));
      }
    }
    return created;
  };

  const handleBatchGenerateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    const count = Math.max(1, Math.min(500, Math.round(Number(batchCount) || 0)));
    if (count < 1) {
      toast('حدد عدد الكوبونات (من 1 إلى 500)', 'err');
      return;
    }
    if (batchScopeType === 'group' && !batchGroupId) {
      toast('اختر المجموعة المستهدفة للدفعة', 'err');
      return;
    }
    if (batchScopeType === 'session' && !batchSessionId) {
      toast('اختر الحصة المستهدفة للدفعة', 'err');
      return;
    }
    if (batchStudentMode === 'specific' && !batchTargetStudentId) {
      toast('اختر الطالب المخصص للدفعة', 'err');
      return;
    }
    if (isAdmin && batchScopeType === 'all' && !batchTeacherId && !batchPlatformWide) {
      toast('اختر المعلم المالك للدفعة العامة، أو فعّل «عام على المنصة كلها» لو قصدك فعلاً', 'err');
      return;
    }

    const resolvedMaxUses = batchUsageMode === 'single' ? 1 : Math.max(1, Number(batchMaxUses) || 1);
    const resolvedDiscountVal =
      batchDiscountType === 'full' ? 100 : Math.max(0, Number(batchDiscountValue) || 0);

    let resolvedTeacherId: string | null = isAdmin ? (batchPlatformWide && batchScopeType === 'all' ? null : batchTeacherId || null) : currentUserId;
    if (batchScopeType === 'group' && batchGroupId) {
      resolvedTeacherId = groupMap.get(batchGroupId)?.teacher_id || resolvedTeacherId;
    } else if (batchScopeType === 'session' && batchSessionId) {
      resolvedTeacherId = sessionMap.get(batchSessionId)?.teacher_id || resolvedTeacherId;
    }

    const parsedGrantedSessions =
      batchScopeType !== 'session' && batchGrantedSessions.trim() !== ''
        ? Math.max(1, Number(batchGrantedSessions) || 1)
        : null;

    const existingSet = new Set(coupons.map((c) => c.code.trim().toUpperCase()));
    const codes: string[] = [];
    let guard = 0;
    while (codes.length < count && guard < count * 20) {
      guard++;
      const candidate = generateRandomCouponCode(batchPrefix || 'NB');
      if (!existingSet.has(candidate)) {
        existingSet.add(candidate);
        codes.push(candidate);
      }
    }

    if (codes.length < count) {
      toast('تعذر توليد عدد كافٍ من الأكواد الفريدة، حاول تغيير البادئة', 'err');
      return;
    }

    const baseTitle =
      batchTitle.trim() || (batchDiscountType === 'full' ? 'كوبون اشتراك كامل' : 'كوبون خصم');

    const rowsToInsert = codes.map((c) => ({
      code: c,
      title: baseTitle,
      created_by: currentUserId,
      teacher_id: resolvedTeacherId,
      scope_type: batchScopeType,
      group_id: batchScopeType === 'group' ? batchGroupId : null,
      session_id: batchScopeType === 'session' ? batchSessionId : null,
      target_student_id: batchStudentMode === 'specific' ? batchTargetStudentId : null,
      discount_type: batchDiscountType,
      discount_value: resolvedDiscountVal,
      max_uses: resolvedMaxUses,
      used_count: 0,
      granted_sessions_count: parsedGrantedSessions,
      is_active: true,
      expires_at: batchExpiresAt ? new Date(batchExpiresAt).toISOString() : null,
      notes: batchNotes.trim() || null,
      is_platform_wide: isAdmin && batchPlatformWide && batchScopeType === 'all'
    }));

    setBatchCreating(true);
    try {
      const created = await insertCouponsBatch(rowsToInsert, parsedGrantedSessions !== null);
      setLastBatchDownload(created);
      if (batchAutoDownloadExcel && created.length > 0) {
        exportCouponsToExcel(created, excelMaps, 'nagy-space-coupons-batch');
      }
      toast(
        batchAutoDownloadExcel
          ? `تم إنشاء ${created.length} كوبون وتنزيل ملف الإكسيل بنجاح`
          : `تم إنشاء ${created.length} كوبون بنجاح`,
        'ok'
      );
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'تعذر إنشاء دفعة الكوبونات', 'err');
    } finally {
      setBatchCreating(false);
    }
  };

  const handleExcelFileSelected = async (file: File | null) => {
    if (!file) return;
    setExcelParsing(true);
    setExcelFileName(file.name);
    try {
      const existingCodes = new Set(coupons.map((c) => c.code.trim().toUpperCase()));
      const parsed = await parseCouponsExcelFile(file, {
        isAdmin,
        currentUserId,
        existingCodes,
        teachers,
        groups,
        sessions,
        students,
        autoGenerateMissingCodes: excelAutoGenerateCodes,
        defaultTeacherId: isAdmin ? (excelDefaultTeacherId || null) : currentUserId,
        platformWide: isAdmin && excelPlatformWide
      });
      setExcelParsedRows(parsed);
      if (parsed.length === 0) {
        toast('الملف لا يحتوي على صفوف كوبونات صالحة للقراءة', 'err');
      } else {
        const validCount = parsed.filter((r) => r.errors.length === 0).length;
        toast(`تمت قراءة ${parsed.length} صف (${validCount} جاهز للاستيراد)`, 'ok');
      }
    } catch (err: any) {
      toast(err?.message || 'تعذر قراءة ملف الإكسيل، تأكد من صيغة الملف (.xlsx / .csv)', 'err');
      setExcelParsedRows([]);
    } finally {
      setExcelParsing(false);
    }
  };

  const validExcelRows = useMemo(
    () => excelParsedRows.filter((r) => r.errors.length === 0),
    [excelParsedRows]
  );

  const handleImportExcelCoupons = async () => {
    if (!supabase || validExcelRows.length === 0) return;
    setExcelImporting(true);
    try {
      const rowsToInsert = validExcelRows.map((r) => ({
        code: r.code,
        title: r.title,
        created_by: currentUserId,
        teacher_id: r.teacher_id,
        scope_type: r.scope_type,
        group_id: r.group_id,
        session_id: r.session_id,
        target_student_id: r.target_student_id,
        discount_type: r.discount_type,
        discount_value: r.discount_value,
        max_uses: r.max_uses,
        used_count: 0,
        granted_sessions_count: r.granted_sessions_count,
        is_active: true,
        expires_at: r.expires_at,
        notes: r.notes,
        is_platform_wide: r.is_platform_wide
      }));

      const created = await insertCouponsBatch(
        rowsToInsert,
        rowsToInsert.some((r) => r.granted_sessions_count !== null)
      );
      setLastBatchDownload(created);
      setExcelParsedRows([]);
      setExcelFileName('');
      toast(`تم استيراد وإنشاء ${created.length} كوبون من ملف الإكسيل بنجاح`, 'ok');
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'حدث خطأ أثناء حفظ الكوبونات المستوردة', 'err');
    } finally {
      setExcelImporting(false);
    }
  };


  const handleConfirmRemainder = async (r: CouponRedemptionRow) => {
    if (!supabase) return;
    const remaining = Number(r.amount_remaining ?? r.final_price ?? 0);
    if (!window.confirm(`تأكيد استلام باقي المبلغ (${remaining} ج.م) من الطالب بره المنصة؟ هيتفتح له الوصول فوراً.`)) return;
    setBusyId(r.id);
    try {
      const { error } = await supabase.rpc('confirm_coupon_remainder', { p_redemption_id: r.id });
      if (error) throw error;
      toast('تم تأكيد استلام الباقي وفتح الوصول للطالب', 'ok');
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'تعذر تأكيد استلام الباقي', 'err');
    } finally { setBusyId(null); }
  };

  const handleRevokeRedemption = async (r: CouponRedemptionRow) => {
    if (!supabase) return;
    if (!window.confirm('إلغاء وصول الطالب ده؟ هيتخصم من رصيده عدد الحصص اللي الكوبون ده اداهاله، ويتقفل عليه الدخول لو رصيده خلص.')) return;
    setBusyId(r.id);
    try {
      const { error } = await supabase.rpc('revoke_coupon_redemption', { p_redemption_id: r.id });
      if (error) throw error;
      toast('تم إلغاء وصول الطالب', 'ok');
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'تعذر إلغاء الوصول', 'err');
    } finally { setBusyId(null); }
  };

  const handleRevokeCouponAccess = async (coupon: CouponRow) => {
    if (!supabase) return;
    if (!window.confirm(`إلغاء وصول كل اللي فعّلوا الكوبون ${coupon.code}؟ هيتخصم من رصيد كل طالب عدد الحصص اللي الكوبون ده اداهاله.`)) return;
    setBusyId(coupon.id);
    try {
      const { data, error } = await supabase.rpc('revoke_coupon_access', { p_coupon_id: coupon.id });
      if (error) throw error;
      toast(`تم إلغاء وصول ${(data as any)?.revoked_count ?? ''} عملية تفعيل`, 'ok');
      setDeleteTarget(null);
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'تعذر إلغاء وصول المفعّلين', 'err');
    } finally { setBusyId(null); }
  };

  // Pending partial payments first, then newest.
  const sortedRedemptions = useMemo(() => {
    const rank = (r: CouponRedemptionRow) =>
      r.status === 'pending_partial' ? 0 : r.status === 'partial_applied' ? 1 : r.status === 'revoked' ? 3 : 2;
    return [...redemptions].sort((a, b) =>
      rank(a) - rank(b) || new Date(b.redeemed_at).getTime() - new Date(a.redeemed_at).getTime());
  }, [redemptions]);

  // Revenue report: recorded amounts = amount_covered (legacy rows fall back
  // to discount_applied), excluding revoked. Pending remainder shown apart.
  const revenue = useMemo(() => {
    const now = Date.now();
    const inPeriod = (iso: string) => {
      const t = new Date(iso).getTime();
      if (revenuePeriod === '30d') return now - t <= 30 * 24 * 3600 * 1000;
      if (revenuePeriod === 'month') {
        const d = new Date(iso); const n = new Date();
        return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth();
      }
      return true;
    };
    const rows = redemptions.filter((r) => r.status !== 'revoked' && inPeriod(r.redeemed_at));
    const recorded = (r: CouponRedemptionRow) =>
      Number(r.amount_covered ?? r.discount_applied ?? 0);
    const byTarget = new Map<string, { label: string; count: number; total: number }>();
    const byMonth = new Map<string, { count: number; total: number }>();
    let total = 0; let pendingRemainder = 0;
    for (const r of rows) {
      total += recorded(r);
      if (r.status === 'pending_partial') pendingRemainder += Number(r.amount_remaining ?? 0);
      const label = r.target_type === 'group'
        ? `مجموعة: ${groupMap.get(r.target_id)?.name || '—'}`
        : `حصة: ${sessionMap.get(r.target_id)?.title || '—'}`;
      const t = byTarget.get(label) || { label, count: 0, total: 0 };
      t.count++; t.total += recorded(r); byTarget.set(label, t);
      const mk = r.redeemed_at.slice(0, 7);
      const m = byMonth.get(mk) || { count: 0, total: 0 };
      m.count++; m.total += recorded(r); byMonth.set(mk, m);
    }
    return {
      total: Math.round(total), count: rows.length,
      pendingRemainder: Math.round(pendingRemainder),
      byTarget: [...byTarget.values()].sort((a, b) => b.total - a.total),
      byMonth: [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 6)
    };
  }, [redemptions, revenuePeriod, groupMap, sessionMap]);

  const handleDeleteCoupon = async () => {
    if (!supabase || !deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      const { error } = await supabase.from('coupons').delete().eq('id', deleteTarget.id);
      if (error) throw error;
      toast('تم حذف الكوبون نهائياً', 'ok');
      setDeleteTarget(null);
      await onReload();
    } catch (err: any) {
      toast(err?.message || 'تعذر حذف الكوبون', 'err');
    } finally {
      setBusyId(null);
    }
  };

  if (tablesUnavailable) {
    return (
      <div className="nb-card border-[#FBBF24]/35 bg-[#FBBF24]/8 p-6 text-center space-y-3">
        <Ticket className="mx-auto h-8 w-8 text-[#FBBF24]" />
        <h3 className="text-[16px] font-bold text-[#F4F7FF]">الميزة دي بتتجهز وهتفتح قريب</h3>
        <p className="mx-auto max-w-xl text-[13px] text-[#A8B6D8]">
          بنجهّز لك اشتراكي وباقتي وأكواد الدخول دلوقتي. ارجع بعد شوية واضغط إعادة التحقق، وهتلاقيها جاهزة.
        </p>
        <div>
          <button type="button" onClick={() => void onReload()} className="nb-btn h-9 px-4 text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            <span>إعادة التحقق</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {tablesError && (
        <div className="nb-card border-[#FB7185]/40 bg-[#FB7185]/10 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="h-5 w-5 text-[#FB7185] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[13.5px] font-bold text-[#ffd2d2]">حصلت مشكلة صغيرة في تحميل الأكواد</div>
              <div className="text-[12.5px] text-[#f4b6b6] mt-0.5 break-words">معلش، جرّب إعادة المحاولة بعد شوية — أكوادك محفوظة ومفيش حاجة ضاعت.</div>
            </div>
          </div>
          <button type="button" onClick={() => void onReload()} className="nb-btn h-9 px-3 text-xs shrink-0">
            <RefreshCw className="h-3.5 w-3.5" />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      )}
      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="nb-card p-4">
          <div className="text-[12px] text-[#A8B6D8]">إجمالي الكوبونات</div>
          <div className="nb-tabular mt-1 text-[24px] font-extrabold text-[#F4F7FF]">{stats.total}</div>
        </div>
        <div className="nb-card p-4">
          <div className="text-[12px] text-[#A8B6D8]">الكوبونات النشطة المتاحة</div>
          <div className="nb-tabular mt-1 text-[24px] font-extrabold text-[#34D399]">{stats.active}</div>
        </div>
        <div className="nb-card p-4">
          <div className="text-[12px] text-[#A8B6D8]">مرات الاستخدام المنفذة</div>
          <div className="nb-tabular mt-1 text-[24px] font-extrabold text-[#2E7CF6]">{stats.used}</div>
        </div>
        <div className="nb-card p-4">
          <div className="text-[12px] text-[#A8B6D8]">إجمالي قيمة الخصومات</div>
          <div className="nb-tabular mt-1 text-[24px] font-extrabold text-[#FBBF24]">{stats.discountTotal}</div>
        </div>
      </div>

      {/* Header & Create Form Toggle */}
      <div className="nb-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[17px] font-bold text-[#F4F7FF]">
              <Ticket className="h-5 w-5 text-[#FBBF24]" />
              <span>اشتراكي وباقتي — أكواد الدخول</span>
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[#A8B6D8]">
              اعمل أكواد دخول لطالب واحد أو دفعة كاملة لمجموعتك، وحدّد كل كود يفتح إيه ويتستخدم كام مرة.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {coupons.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  exportCouponsToExcel(filteredCoupons, excelMaps, 'nagy-space-coupons');
                  toast(`تم تصدير ${filteredCoupons.length} كوبون إلى ملف إكسيل`, 'ok');
                }}
                className="nb-btn h-10 whitespace-nowrap shrink-0 px-3.5 text-xs"
              >
                <Download className="h-4 w-4 text-[#34D399]" />
                <span>تصدير إكسيل (.xlsx)</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setShowBatchPanel((v) => !v);
                setShowCreateForm(false);
              }}
              className={`nb-btn h-10 whitespace-nowrap shrink-0 px-3.5 text-xs ${
                showBatchPanel ? 'border-[#34D399]/50 bg-[#34D399]/15 text-[#34D399]' : ''
              }`}
            >
              <FileSpreadsheet className="h-4 w-4 text-[#34D399]" />
              <span>{showBatchPanel ? 'إغلاق الدفعة والإكسيل' : 'دفعة كوبونات / إكسيل'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCreateForm((v) => !v);
                setShowBatchPanel(false);
              }}
              className="nb-btn nb-btn-primary h-10 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>{showCreateForm ? 'إغلاق نموذج الإنشاء' : 'إنشاء كوبون جديد'}</span>
            </button>
          </div>
        </div>

        {lastBatchDownload && lastBatchDownload.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-4 py-3 text-xs">
            <span className="font-semibold text-[#d7f9ea]">
              آخر دفعة تم إنشاؤها: <strong className="nb-tabular">{lastBatchDownload.length}</strong> كوبون جاهز للاستخدام.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => exportCouponsToExcel(lastBatchDownload, excelMaps, 'nagy-space-coupons-batch')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#34D399] px-3 font-bold text-[#06231A] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>تنزيل ملف إكسيل الدفعة (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={() => setLastBatchDownload(null)}
                className="text-[#A8B6D8] hover:text-[#F4F7FF] p-1 cursor-pointer"
                title="إخفاء"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {showBatchPanel && (
          <div className="mt-5 space-y-5 border-t border-[#16244A] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1 rounded-xl border border-[#16244A] bg-[#050A18] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setBatchTab('generate')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                    batchTab === 'generate'
                      ? 'bg-[#34D399] text-[#06231A]'
                      : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>توليد دفعة كوبونات + تصدير إكسيل</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBatchTab('import')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                    batchTab === 'import'
                      ? 'bg-[#2E7CF6] text-[#050A18]'
                      : 'text-[#A8B6D8] hover:text-[#F4F7FF]'
                  }`}
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>استيراد من ملف إكسيل (.xlsx / .csv)</span>
                </button>
              </div>
            </div>

            {batchTab === 'generate' ? (
              <form onSubmit={handleBatchGenerateSubmit} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                  <div>
                    <label className="nb-label">عدد الكوبونات المطلوبة (1–500) *</label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      dir="ltr"
                      className="nb-input nb-tabular"
                      value={batchCount}
                      onChange={(e) => setBatchCount(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label className="nb-label">بادئة الأكواد</label>
                    <input
                      className="nb-input nb-tabular font-mono uppercase tracking-wider"
                      dir="ltr"
                      placeholder="NB"
                      value={batchPrefix}
                      onChange={(e) => setBatchPrefix(e.target.value.toUpperCase())}
                    />
                  </div>
                  <div>
                    <label className="nb-label">اسم / وصف الدفعة</label>
                    <input
                      className="nb-input"
                      placeholder="مثال: دفعة شهر نوفمبر - أولى ثانوي"
                      value={batchTitle}
                      onChange={(e) => setBatchTitle(e.target.value)}
                    />
                  </div>
                  {isAdmin && (
                    <div>
                      <label className="nb-label">المعلم المالك</label>
                      <select
                        className="nb-input"
                        value={batchTeacherId}
                        onChange={(e) => {
                          setBatchTeacherId(e.target.value);
                          setBatchGroupId('');
                          setBatchSessionId('');
                        }}
                      >
                        <option value="">— اختر المعلم المالك (إلزامي للعام) —</option>
                        {teachers
                          .filter((t) => t.role === 'teacher' && t.account_status === 'approved')
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.full_name}
                            </option>
                          ))}
                      </select>
                      <label className="mt-2 flex items-start gap-2 text-[12px] text-[#FBBF24] cursor-pointer">
                        <input type="checkbox" checked={batchPlatformWide} onChange={(e) => setBatchPlatformWide(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#FBBF24]" />
                        <span>عام على المنصة كلها (أي معلم) — تحذير: الكوبون ده هيفتح مجموعات وحصص أي معلم، فعّله بس لو قصدك فعلاً.</span>
                      </label>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <label className="nb-label">نطاق عمل الكوبونات</label>
                    <select
                      className="nb-input"
                      value={batchScopeType}
                      onChange={(e) => setBatchScopeType(e.target.value as 'all' | 'group' | 'session')}
                    >
                      <option value="all">عام (أي حصة أو مجموعة)</option>
                      <option value="group">مجموعة محددة بعينها</option>
                      <option value="session">حصة محددة بعينها</option>
                    </select>
                  </div>

                  {batchScopeType === 'group' && (
                    <div>
                      <label className="nb-label">اختر المجموعة *</label>
                      <select
                        className="nb-input"
                        value={batchGroupId}
                        onChange={(e) => setBatchGroupId(e.target.value)}
                        required
                      >
                        <option value="">— اختر المجموعة —</option>
                        {batchAvailableGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                            {isAdmin && teacherMap.get(g.teacher_id)
                              ? ` (${teacherMap.get(g.teacher_id)?.full_name})`
                              : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {batchScopeType === 'session' && (
                    <div>
                      <label className="nb-label">اختر الحصة *</label>
                      <select
                        className="nb-input"
                        value={batchSessionId}
                        onChange={(e) => setBatchSessionId(e.target.value)}
                        required
                      >
                        <option value="">— اختر الحصة —</option>
                        {batchAvailableSessions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title} ({s.room_code})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="nb-label">تخصيص الطالب</label>
                    <select
                      className="nb-input"
                      value={batchStudentMode}
                      onChange={(e) => setBatchStudentMode(e.target.value as 'any' | 'specific')}
                    >
                      <option value="any">متاح لأي طالب</option>
                      <option value="specific">مخصص لطالب بعينه فقط</option>
                    </select>
                  </div>

                  {batchStudentMode === 'specific' && (
                    <div>
                      <label className="nb-label">اختر الطالب *</label>
                      <select
                        className="nb-input"
                        value={batchTargetStudentId}
                        onChange={(e) => setBatchTargetStudentId(e.target.value)}
                        required
                      >
                        <option value="">— اختر الطالب —</option>
                        {students.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.full_name} ({st.email})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                  <div>
                    <label className="nb-label">صلاحية كل كوبون</label>
                    <select
                      className="nb-input"
                      value={batchUsageMode}
                      onChange={(e) => setBatchUsageMode(e.target.value as 'single' | 'multi')}
                    >
                      <option value="single">يعمل مرة واحدة فقط</option>
                      <option value="multi">عدد محدد من المرات</option>
                    </select>
                  </div>

                  {batchUsageMode === 'multi' && (
                    <div>
                      <label className="nb-label">الحد الأقصى لكل كوبون</label>
                      <input
                        type="number"
                        min={2}
                        max={10000}
                        dir="ltr"
                        className="nb-input nb-tabular"
                        value={batchMaxUses}
                        onChange={(e) => setBatchMaxUses(e.target.value)}
                        required
                      />
                    </div>
                  )}

                  <div>
                    <label className="nb-label">قيمة الدفع / الخصم</label>
                    <select
                      className="nb-input"
                      value={batchDiscountType}
                      onChange={(e) => setBatchDiscountType(e.target.value as 'full' | 'percent' | 'fixed')}
                    >
                      <option value="full">تغطية كاملة (100% / فتح مجاني)</option>
                      <option value="percent">خصم بنسبة مئوية (%)</option>
                      <option value="fixed">خصم بمبلغ ثابت</option>
                    </select>
                  </div>

                  {batchDiscountType !== 'full' && (
                    <div>
                      <label className="nb-label">
                        {batchDiscountType === 'percent' ? 'النسبة (%)' : 'المبلغ المخصوم'}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={batchDiscountType === 'percent' ? 100 : 100000}
                        dir="ltr"
                        className="nb-input nb-tabular"
                        value={batchDiscountValue}
                        onChange={(e) => setBatchDiscountValue(e.target.value)}
                        required
                      />
                    </div>
                  )}

                  <div>
                    <label className="nb-label">تاريخ الانتهاء (اختياري)</label>
                    <input
                      type="datetime-local"
                      dir="ltr"
                      className="nb-input nb-tabular"
                      value={batchExpiresAt}
                      onChange={(e) => setBatchExpiresAt(e.target.value)}
                    />
                  </div>

                  {batchScopeType !== 'session' && (
                    <div>
                      <label className="nb-label">عدد الحصص بالباقة (اختياري)</label>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        dir="ltr"
                        className="nb-input nb-tabular"
                        placeholder="تلقائي حسب المجموعة"
                        value={batchGrantedSessions}
                        onChange={(e) => setBatchGrantedSessions(e.target.value)}
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4 flex-1 min-w-[260px]">
                    <input
                      className="nb-input flex-1 min-w-[200px]"
                      placeholder="ملاحظات داخلية للدفعة (اختياري)"
                      value={batchNotes}
                      onChange={(e) => setBatchNotes(e.target.value)}
                    />
                    <label className="inline-flex items-center gap-2 text-xs text-[#C9D6F5] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={batchAutoDownloadExcel}
                        onChange={(e) => setBatchAutoDownloadExcel(e.target.checked)}
                        className="h-4 w-4 accent-[#34D399]"
                      />
                      <span>تنزيل ملف إكسيل (.xlsx) تلقائياً بعد الإنشاء</span>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={batchCreating}
                    className="nb-btn nb-btn-primary whitespace-nowrap shrink-0"
                  >
                    <FileSpreadsheet className="h-4 w-4" />
                    <span>
                      {batchCreating
                        ? 'جارٍ إنشاء الدفعة…'
                        : `إنشاء ${Math.max(1, Math.min(500, Number(batchCount) || 1))} كوبون وتنزيل إكسيل`}
                    </span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#050A18] p-4">
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-[#F4F7FF]">
                      رفع ملف إكسيل لإنشاء كوبونات دفعة واحدة
                    </div>
                    <p className="text-xs text-[#A8B6D8]">
                      نزّل القالب الجاهز (يحتوي على ورقة دليل بأسماء مجموعاتك وحصصك وطلابك)، املأ الصفوف، ثم ارفعه هنا للمعاينة والحفظ دفعة واحدة.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadCouponsExcelTemplate({
                          isAdmin,
                          teachers,
                          groups,
                          sessions,
                          students
                        })
                      }
                      className="nb-btn h-9 px-3.5 text-xs whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5 text-[#2E7CF6]" />
                      <span>تحميل قالب إكسيل (.xlsx)</span>
                    </button>

                    <label className="nb-btn nb-btn-primary h-9 px-3.5 text-xs whitespace-nowrap shrink-0 cursor-pointer">
                      <Upload className="h-3.5 w-3.5" />
                      <span>{excelParsing ? 'جارٍ القراءة…' : 'اختيار ملف إكسيل (.xlsx / .csv)'}</span>
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0] || null;
                          void handleExcelFileSelected(file);
                          e.currentTarget.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <label className="inline-flex items-center gap-2 text-[#C9D6F5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={excelAutoGenerateCodes}
                      onChange={(e) => setExcelAutoGenerateCodes(e.target.checked)}
                      className="h-4 w-4 accent-[#2E7CF6]"
                    />
                    <span>توليد كود عشوائي تلقائياً للصفوف التي يكون عمود الكود فيها فارغاً</span>
                  </label>

                  {isAdmin && (
                    <div className="flex items-center gap-2">
                      <span className="text-[#A8B6D8]">المعلم الافتراضي للكوبونات العامة:</span>
                      <select
                        className="nb-input h-8 w-auto min-w-[180px] text-xs"
                        value={excelDefaultTeacherId}
                        onChange={(e) => setExcelDefaultTeacherId(e.target.value)}
                      >
                        <option value="">— اختر المعلم الافتراضي —</option>
                        {teachers
                          .filter((t) => t.role === 'teacher' && t.account_status === 'approved')
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.full_name}
                            </option>
                          ))}
                      </select>
                      <label className="flex items-center gap-1.5 text-[12px] text-[#FBBF24] cursor-pointer">
                        <input type="checkbox" checked={excelPlatformWide} onChange={(e) => setExcelPlatformWide(e.target.checked)} className="h-4 w-4 accent-[#FBBF24]" />
                        <span>عام على المنصة كلها (تحذير: يفتح أي معلم)</span>
                      </label>
                    </div>
                  )}
                </div>

                {excelParsedRows.length > 0 && (
                  <div className="space-y-3 rounded-xl border border-[#16244A] bg-[#050A18] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs text-[#C9D6F5] nb-tabular">
                        الملف: <strong className="text-[#F4F7FF]">{excelFileName}</strong> · الإجمالي:{' '}
                        <strong>{excelParsedRows.length}</strong> صف · جاهز للحفظ:{' '}
                        <strong className="text-[#34D399]">{validExcelRows.length}</strong>
                        {excelParsedRows.length - validExcelRows.length > 0 && (
                          <span className="text-[#FB7185]">
                            {' '}
                            · أخطاء: {excelParsedRows.length - validExcelRows.length}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setExcelParsedRows([]);
                            setExcelFileName('');
                          }}
                          className="nb-btn h-8 px-3 text-xs"
                        >
                          مسح المعاينة
                        </button>
                        <button
                          type="button"
                          disabled={excelImporting || validExcelRows.length === 0}
                          onClick={() => void handleImportExcelCoupons()}
                          className="nb-btn nb-btn-primary h-8 px-4 text-xs disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>
                            {excelImporting
                              ? 'جارٍ الاستيراد…'
                              : `استيراد وحفظ (${validExcelRows.length}) كوبون`}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="max-h-72 overflow-auto">
                      <table className="w-full border-collapse text-right text-xs nb-tabular">
                        <thead>
                          <tr className="border-b border-[#16244A] text-[12px] text-[#A8B6D8]">
                            <th className="py-2 px-2.5">#</th>
                            <th className="py-2 px-2.5">الكود</th>
                            <th className="py-2 px-2.5">العنوان</th>
                            <th className="py-2 px-2.5">النطاق</th>
                            <th className="py-2 px-2.5">الطالب</th>
                            <th className="py-2 px-2.5">الخصم</th>
                            <th className="py-2 px-2.5">الاستخدام</th>
                            <th className="py-2 px-2.5">الحالة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#16244A]">
                          {excelParsedRows.map((row) => (
                            <tr key={`${row.rowNumber}-${row.code}`}>
                              <td className="py-2 px-2.5 text-[#A8B6D8]">{row.rowNumber}</td>
                              <td className="py-2 px-2.5 font-mono font-bold text-[#FBBF24]" dir="ltr">
                                {row.code || '—'}
                                {row.autoGeneratedCode && (
                                  <span className="mr-1.5 font-sans text-[12px] font-normal text-[#2E7CF6]">
                                    (تلقائي)
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-2.5 text-[#F4F7FF]">{row.title}</td>
                              <td className="py-2 px-2.5 text-[#C9D6F5]">{row.scopeLabel}</td>
                              <td className="py-2 px-2.5 text-[#A8B6D8]">{row.studentLabel}</td>
                              <td className="py-2 px-2.5 text-[#F4F7FF]">
                                {row.discount_type === 'full'
                                  ? '100%'
                                  : row.discount_type === 'percent'
                                    ? `${row.discount_value}%`
                                    : `${row.discount_value}`}
                              </td>
                              <td className="py-2 px-2.5 text-[#C9D6F5]">{row.max_uses}</td>
                              <td className="py-2 px-2.5">
                                {row.errors.length === 0 ? (
                                  <span className="font-semibold text-[#34D399]">جاهز</span>
                                ) : (
                                  <span className="font-semibold text-[#FB7185]">{row.errors.join(' · ')}</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {showCreateForm && (
          <form onSubmit={handleCreateCoupon} className="mt-5 space-y-4 border-t border-[#16244A] pt-5">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="nb-label">كود الكوبون *</label>
                <div className="flex gap-2">
                  <input
                    className="nb-input nb-tabular font-mono uppercase tracking-wider"
                    dir="ltr"
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setCode(generateCouponCode())}
                    className="nb-btn whitespace-nowrap shrink-0 px-3 text-[12px]"
                  >
                    توليد
                  </button>
                </div>
              </div>
              <div>
                <label className="nb-label">اسم / وصف الكوبون</label>
                <input
                  className="nb-input"
                  placeholder="مثال: كوبون الشهر الأول - الصف الثالث"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              {isAdmin && (
                <div>
                  <label className="nb-label">المعلم المالك للكوبون</label>
                  <select
                    className="nb-input"
                    value={selectedTeacherId}
                    onChange={(e) => {
                      setSelectedTeacherId(e.target.value);
                      setGroupId('');
                      setSessionId('');
                    }}
                  >
                    <option value="">— اختر المعلم المالك (إلزامي للعام) —</option>
                    {teachers
                      .filter((t) => t.role === 'teacher' && t.account_status === 'approved')
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.full_name}
                        </option>
                      ))}
                  </select>
                  <label className="mt-2 flex items-start gap-2 text-[12px] text-[#FBBF24] cursor-pointer">
                        <input type="checkbox" checked={platformWide} onChange={(e) => setPlatformWide(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#FBBF24]" />
                        <span>عام على المنصة كلها (أي معلم) — تحذير: الكوبون ده هيفتح مجموعات وحصص أي معلم، فعّله بس لو قصدك فعلاً.</span>
                      </label>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="nb-label">نطاق عمل الكوبون</label>
                <select
                  className="nb-input"
                  value={scopeType}
                  onChange={(e) => setScopeType(e.target.value as 'all' | 'group' | 'session')}
                >
                  <option value="all">عام (أي حصة أو مجموعة)</option>
                  <option value="group">مجموعة محددة بعينها</option>
                  <option value="session">حصة محددة بعينها</option>
                </select>
              </div>

              {scopeType === 'group' && (
                <div>
                  <label className="nb-label">اختر المجموعة *</label>
                  <select
                    className="nb-input"
                    value={groupId}
                    onChange={(e) => setGroupId(e.target.value)}
                    required
                  >
                    <option value="">— اختر المجموعة —</option>
                    {availableGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                        {isAdmin && teacherMap.get(g.teacher_id)
                          ? ` (${teacherMap.get(g.teacher_id)?.full_name})`
                          : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {scopeType === 'session' && (
                <div>
                  <label className="nb-label">اختر الحصة *</label>
                  <select
                    className="nb-input"
                    value={sessionId}
                    onChange={(e) => setSessionId(e.target.value)}
                    required
                  >
                    <option value="">— اختر الحصة —</option>
                    {availableSessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} ({s.room_code})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="nb-label">تخصيص الطالب</label>
                <select
                  className="nb-input"
                  value={studentMode}
                  onChange={(e) => setStudentMode(e.target.value as 'any' | 'specific')}
                >
                  <option value="any">متاح لأي طالب</option>
                  <option value="specific">مخصص لطالب بعينه فقط</option>
                </select>
              </div>

              {studentMode === 'specific' && (
                <div>
                  <label className="nb-label">اختر الطالب *</label>
                  <select
                    className="nb-input"
                    value={targetStudentId}
                    onChange={(e) => setTargetStudentId(e.target.value)}
                    required
                  >
                    <option value="">— اختر الطالب —</option>
                    {students.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.full_name} ({st.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div>
                <label className="nb-label">صلاحية الاستخدام</label>
                <select
                  className="nb-input"
                  value={usageMode}
                  onChange={(e) => setUsageMode(e.target.value as 'single' | 'multi')}
                >
                  <option value="single">يعمل مرة واحدة فقط</option>
                  <option value="multi">عدد محدد من المرات</option>
                </select>
              </div>

              {usageMode === 'multi' && (
                <div>
                  <label className="nb-label">الحد الأقصى للاستخدام</label>
                  <input
                    type="number"
                    min={2}
                    max={10000}
                    dir="ltr"
                    className="nb-input nb-tabular"
                    value={maxUses}
                    onChange={(e) => setMaxUses(e.target.value)}
                    required
                  />
                </div>
              )}

              <div>
                <label className="nb-label">قيمة الدفع / الخصم</label>
                <select
                  className="nb-input"
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value as 'full' | 'percent' | 'fixed')}
                >
                  <option value="full">تغطية كاملة (100% / فتح مجاني)</option>
                  <option value="percent">خصم بنسبة مئوية (%)</option>
                  <option value="fixed">خصم بمبلغ ثابت</option>
                </select>
              </div>

              {discountType !== 'full' && (
                <div>
                  <label className="nb-label">
                    {discountType === 'percent' ? 'النسبة (%)' : 'المبلغ المخصوم'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={discountType === 'percent' ? 100 : 100000}
                    dir="ltr"
                    className="nb-input nb-tabular"
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    required
                  />
                </div>
              )}

              <div>
                <label className="nb-label">تاريخ الانتهاء (اختياري)</label>
                <input
                  type="datetime-local"
                  dir="ltr"
                  className="nb-input nb-tabular"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                />
              </div>

              {scopeType !== 'session' && (
                <div>
                  <label className="nb-label">عدد الحصص بالباقة (اختياري)</label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    dir="ltr"
                    className="nb-input nb-tabular"
                    placeholder="تلقائي حسب المجموعة"
                    value={grantedSessionsCount}
                    onChange={(e) => setGrantedSessionsCount(e.target.value)}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <input
                className="nb-input flex-1 min-w-[220px]"
                placeholder="ملاحظات داخلية (اختياري)"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
              <button
                type="submit"
                disabled={creating}
                className="nb-btn nb-btn-primary whitespace-nowrap shrink-0"
              >
                <Check className="h-4 w-4" />
                <span>{creating ? 'جارٍ الحفظ...' : 'حفظ وتفعيل الكوبون'}</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Filter & Coupons List */}
      <div className="nb-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A8B6D8]" />
            <input
              className="nb-input pr-9"
              placeholder="ابحث بالكود، الاسم، المجموعة، الحصة، أو الطالب..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'all', label: 'الكل' },
                { id: 'active', label: 'نشط' },
                { id: 'exhausted', label: 'مستنفد / منتهي' },
                { id: 'disabled', label: 'معطل' }
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setStatusFilter(btn.id)}
                className={`nb-btn h-9 whitespace-nowrap shrink-0 px-3 text-[12.5px] ${
                  statusFilter === btn.id ? 'border-[#2E7CF6] bg-[#2E7CF6]/18 text-[#F4F7FF]' : ''
                }`}
              >
                {btn.label}
              </button>
            ))}

            <select
              className="nb-input h-9 w-auto min-w-[130px] text-[12.5px]"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as any)}
            >
              <option value="all">كل النطاقات</option>
              <option value="general">عام</option>
              <option value="group">مجموعة محددة</option>
              <option value="session">حصة محددة</option>
            </select>
          </div>
        </div>

        {filteredCoupons.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#16244A] py-10 text-center text-[13.5px] text-[#A8B6D8]">
            مفيش أكواد مطابقة للفلتر ده — جرّب تغيّره، أو اعمل أول كود من الزر اللي فوق.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-right text-[13px] nb-tabular">
              <thead>
                <tr className="border-b border-[#16244A] text-[12px] text-[#A8B6D8]">
                  <th className="py-2.5 px-3 font-semibold">الكود</th>
                  <th className="py-2.5 px-3 font-semibold">النطاق والتخصيص</th>
                  <th className="py-2.5 px-3 font-semibold">الخصم</th>
                  <th className="py-2.5 px-3 font-semibold">الاستخدام</th>
                  <th className="py-2.5 px-3 font-semibold">الحالة</th>
                  <th className="py-2.5 px-3 font-semibold text-left">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#16244A]">
                {filteredCoupons.map((c) => {
                  const targetGroup = c.group_id ? groupMap.get(c.group_id) : null;
                  const targetSession = c.session_id ? sessionMap.get(c.session_id) : null;
                  const targetStudent = c.target_student_id ? studentMap.get(c.target_student_id) : null;
                  const ownerTeacher = c.teacher_id ? teacherMap.get(c.teacher_id) : null;
                  const exhausted = c.used_count >= c.max_uses;
                  const expired = !!c.expires_at && new Date(c.expires_at).getTime() <= Date.now();
                  const pct = Math.min(100, Math.round((c.used_count / Math.max(1, c.max_uses)) * 100));

                  return (
                    <tr key={c.id} className="hover:bg-[#0A1226]/70">
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <code className="font-mono text-[13.5px] font-bold tracking-wider text-[#FBBF24]" dir="ltr">
                            {c.code}
                          </code>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(c.code, `تم نسخ الكود ${c.code}`)}
                            className="text-[#A8B6D8] hover:text-[#F4F7FF]"
                            title="نسخ الكود"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {c.title && <div className="mt-0.5 text-[11.5px] text-[#A8B6D8]">{c.title}</div>}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#F4F7FF]">
                          <Layers className="h-3.5 w-3.5 text-[#2E7CF6]" />
                          {c.scope_type === 'all' && <span>{c.is_platform_wide ? 'عام على المنصة كلها' : 'اشتراك عام'}</span>}
                          {c.scope_type === 'group' && <span>مجموعة: {targetGroup?.name || 'محددة'}</span>}
                          {c.scope_type === 'session' && <span>حصة: {targetSession?.title || 'محددة'}</span>}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-[#A8B6D8]">
                          <span className="inline-flex items-center gap-1">
                            {targetStudent ? (
                              <>
                                <UserCheck className="h-3 w-3 text-[#34D399]" />
                                <span className="text-[#34D399]">لطالب: {targetStudent.full_name}</span>
                              </>
                            ) : (
                              <>
                                <Users className="h-3 w-3" />
                                <span>لأي طالب</span>
                              </>
                            )}
                          </span>
                          {isAdmin && ownerTeacher && (
                            <span>· المعلم: {ownerTeacher.full_name}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-semibold text-[#F4F7FF]">
                        {c.discount_type === 'full'
                          ? 'تغطية 100%'
                          : c.discount_type === 'percent'
                            ? `${c.discount_value}% خصم`
                            : `${c.discount_value} خصم ثابت`}
                        {c.granted_sessions_count != null && c.scope_type !== 'session' && (
                          <div className="mt-0.5 text-[12px] font-normal text-[#2E7CF6]">
                            {c.granted_sessions_count} حصص للباقة
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-[#F4F7FF]">
                            {c.used_count} / {c.max_uses}
                          </span>
                          <span className="text-[12px] text-[#A8B6D8]">
                            ({c.max_uses === 1 ? 'مرة واحدة' : 'متعدد'})
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-[#16244A]">
                          <div
                            className={`h-full ${exhausted ? 'bg-[#FB7185]' : 'bg-[#2E7CF6]'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        {!c.is_active ? (
                          <span className="text-[12px] font-semibold text-[#A8B6D8]">معطل</span>
                        ) : expired ? (
                          <span className="text-[12px] font-semibold text-[#FB7185]">منتهي الصلاحية</span>
                        ) : exhausted ? (
                          <span className="text-[12px] font-semibold text-[#FBBF24]">مكتمل الاستخدام</span>
                        ) : (
                          <span className="text-[12px] font-semibold text-[#34D399]">نشط وجاهز</span>
                        )}
                        {c.expires_at && (
                          <div className="mt-0.5 text-[12px] text-[#A8B6D8]">
                            حتى {formatArDateTime(c.expires_at)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={busyId === c.id}
                            onClick={() => handleToggleActive(c)}
                            className="nb-btn h-8 whitespace-nowrap shrink-0 px-2.5 text-[12px]"
                            title={c.is_active ? 'تعطيل الكوبون' : 'تفعيل الكوبون'}
                          >
                            {c.is_active ? (
                              <ToggleRight className="h-4 w-4 text-[#34D399]" />
                            ) : (
                              <ToggleLeft className="h-4 w-4 text-[#A8B6D8]" />
                            )}
                            <span>{c.is_active ? 'تعطيل' : 'تفعيل'}</span>
                          </button>
                          {redemptions.some((r) => r.coupon_id === c.id && r.status !== 'revoked') && (
                            <button
                              type="button"
                              disabled={busyId === c.id}
                              onClick={() => handleRevokeCouponAccess(c)}
                              className="nb-btn h-8 whitespace-nowrap shrink-0 px-2.5 text-[12px] text-[#FB7185]"
                              title="إلغاء وصول كل اللي فعّلوا الكوبون ده"
                            >
                              <span>إلغاء وصول المفعّلين</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyId === c.id}
                            onClick={() => setDeleteTarget(c)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/10 text-[#FB7185] hover:bg-[#FB7185]/20"
                            title="حذف الكوبون"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>


      {/* Revenue report (recorded amounts) */}
      <div className="nb-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[15px] font-bold text-[#F4F7FF]">تقرير الإيرادات المسجلة</h3>
          <select value={revenuePeriod} onChange={(e) => setRevenuePeriod(e.target.value as any)}
            className="nb-input h-9 w-auto min-w-[150px] text-[12.5px]">
            <option value="all">كل الفترات</option>
            <option value="month">الشهر ده</option>
            <option value="30d">آخر 30 يوم</option>
          </select>
        </div>
        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="rounded-xl border border-[#16244A] bg-[#050A18] p-3">
            <div className="text-[12px] text-[#A8B6D8]">إيرادات مسجلة (ج.م)</div>
            <div className="nb-tabular mt-1 text-[20px] font-extrabold text-[#34D399]">{revenue.total}</div>
          </div>
          <div className="rounded-xl border border-[#16244A] bg-[#050A18] p-3">
            <div className="text-[12px] text-[#A8B6D8]">عمليات تفعيل</div>
            <div className="nb-tabular mt-1 text-[20px] font-extrabold text-[#F4F7FF]">{revenue.count}</div>
          </div>
          <div className="rounded-xl border border-[#16244A] bg-[#050A18] p-3">
            <div className="text-[12px] text-[#A8B6D8]">باقي مستني تأكيد (ج.م)</div>
            <div className="nb-tabular mt-1 text-[20px] font-extrabold text-[#FBBF24]">{revenue.pendingRemainder}</div>
          </div>
        </div>
        {revenue.byTarget.length > 0 && (
          <div className="mt-4 grid gap-4 md:grid-cols-2 text-[12.5px] nb-tabular">
            <div>
              <div className="mb-1.5 font-bold text-[#A8B6D8]">حسب المجموعة / الحصة</div>
              {revenue.byTarget.slice(0, 8).map((t) => (
                <div key={t.label} className="flex items-center justify-between border-b border-[#16244A] py-1.5">
                  <span className="text-[#C9D6F5]">{t.label} ({t.count})</span>
                  <span className="font-bold text-[#34D399]">{Math.round(t.total)} ج.م</span>
                </div>
              ))}
            </div>
            <div>
              <div className="mb-1.5 font-bold text-[#A8B6D8]">حسب الشهر</div>
              {revenue.byMonth.map(([mk, m]) => (
                <div key={mk} className="flex items-center justify-between border-b border-[#16244A] py-1.5">
                  <span className="text-[#C9D6F5]" dir="ltr">{mk}</span>
                  <span className="text-[#A8B6D8]">{m.count} عملية</span>
                  <span className="font-bold text-[#34D399]">{Math.round(m.total)} ج.م</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Redemptions History */}
      <div className="nb-card p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[15px] font-bold text-[#F4F7FF]">مين فعّل باقته؟</h3>
          <span className="nb-tabular text-[12px] text-[#A8B6D8]">{redemptions.length} عملية</span>
        </div>
        {redemptions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#16244A] py-7 text-center text-[13px] text-[#A8B6D8]">
            لسه محدش فعّل كود — أول طالب يفعّل باقته هيظهر هنا.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-right text-[12.5px] nb-tabular">
              <thead>
                <tr className="border-b border-[#16244A] text-[11.5px] text-[#A8B6D8]">
                  <th className="py-2 px-3 font-semibold">الطالب</th>
                  <th className="py-2 px-3 font-semibold">الكود</th>
                  <th className="py-2 px-3 font-semibold">العنصر المفتوح</th>
                  <th className="py-2 px-3 font-semibold">القيمة المخصومة</th>
                  <th className="py-2 px-3 font-semibold">الحالة</th>
                  <th className="py-2 px-3 font-semibold">التاريخ</th>
                  <th className="py-2 px-3 font-semibold text-left">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#16244A]">
                {sortedRedemptions.slice(0, 40).map((r) => {
                  const st = studentMap.get(r.student_id);
                  const cp = couponMap.get(r.coupon_id);
                  const targetLabel =
                    r.target_type === 'group'
                      ? `مجموعة: ${groupMap.get(r.target_id)?.name || '—'}`
                      : `حصة: ${sessionMap.get(r.target_id)?.title || '—'}`;
                  return (
                    <tr key={r.id}>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-[#F4F7FF]">{st?.full_name || 'طالب'}</div>
                        {st?.email && <div className="text-[12px] text-[#A8B6D8]">{st.email}</div>}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#FBBF24]" dir="ltr">
                        {cp?.code || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-[#C9D6F5]">{targetLabel}</td>
                      <td className="py-2.5 px-3 text-[#34D399] font-semibold">
                        {r.discount_applied} (الصافي {r.final_price})
                      </td>
                      <td className="py-2.5 px-3">
                        {r.status === 'pending_partial' ? (
                          <span className="font-semibold text-[#FBBF24]">دفعة جزئية — باقي {r.amount_remaining ?? r.final_price} ج.م، الوصول مقفول</span>
                        ) : r.status === 'partial_applied' ? (
                          <span className="text-[#FBBF24]">مساهمة جزئية في الباقي</span>
                        ) : r.status === 'revoked' ? (
                          <span className="text-[#FB7185]">تم إلغاء الوصول</span>
                        ) : (
                          <span className="text-[#34D399]">مفعّل</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[#A8B6D8]">{formatArDateTime(r.redeemed_at)}</td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-end gap-1.5">
                          {r.status === 'pending_partial' && (
                            <button type="button" disabled={busyId === r.id}
                              onClick={() => handleConfirmRemainder(r)}
                              className="nb-btn h-8 whitespace-nowrap shrink-0 px-2.5 text-[12px] text-[#34D399]">
                              <span>تأكيد استلام الباقي</span>
                            </button>
                          )}
                          {r.status !== 'revoked' && (
                            <button type="button" disabled={busyId === r.id}
                              onClick={() => handleRevokeRedemption(r)}
                              className="nb-btn h-8 whitespace-nowrap shrink-0 px-2.5 text-[12px] text-[#FB7185]">
                              <span>إلغاء وصول الطالب</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#060913]/80 p-4 backdrop-blur-sm">
          <div className="nb-card w-full max-w-md border-[#FB7185]/40 p-6">
            <h3 className="text-[16px] font-bold text-[#F4F7FF]">تأكيد حذف الكوبون</h3>
            <p className="mt-2 text-[13px] text-[#A8B6D8]">
              هل أنت متأكد من حذف الكوبون <code className="font-mono text-[#FBBF24]">{deleteTarget.code}</code>؟ لن يتمكن الطلاب من استخدامه بعد الحذف.
            </p>
            <p className="mt-2 rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/10 p-3 text-[12.5px] leading-relaxed text-[#FBBF24]">
              تحذير: الحذف مش هيلغي وصول اللي فعّلوا الكوبون — رصيدهم هيفضل شغال.
              لو عايز تقفل عليهم، اضغط «إلغاء وصول المفعّلين» الأول وبعدين احذف.
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="nb-btn">
                إلغاء
              </button>
              {redemptions.some((r) => r.coupon_id === deleteTarget.id && r.status !== 'revoked') && (
                <button type="button" disabled={busyId === deleteTarget.id}
                  onClick={() => handleRevokeCouponAccess(deleteTarget)}
                  className="nb-btn text-[#FB7185]">
                  إلغاء وصول المفعّلين أولاً
                </button>
              )}
              <button
                type="button"
                disabled={busyId === deleteTarget.id}
                onClick={handleDeleteCoupon}
                className="nb-btn nb-btn-danger"
              >
                تأكيد الحذف
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
