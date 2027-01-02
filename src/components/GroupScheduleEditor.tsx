import React from 'react';
import { Calendar, Clock, Plus, Repeat, Ticket, Trash2 } from 'lucide-react';
import { WEEKDAYS_AR } from '../lib/classroom-helpers';
import type { GroupScheduleSlot } from '../types/classroom';

interface GroupScheduleEditorProps {
  slots: GroupScheduleSlot[];
  onChangeSlots: (slots: GroupScheduleSlot[]) => void;
  recurringWeekly: boolean;
  onChangeRecurringWeekly: (v: boolean) => void;
  price?: string;
  onChangePrice?: (v: string) => void;
  perSessionPrice?: string;
  onChangePerSessionPrice?: (v: string) => void;
  bundleSessionsCount?: string;
  onChangeBundleSessionsCount?: (v: string) => void;
  bundleDurationMonths?: string;
  onChangeBundleDurationMonths?: (v: string) => void;
  allowBundlePayment?: boolean;
  onChangeAllowBundlePayment?: (v: boolean) => void;
  allowPerSessionPayment?: boolean;
  onChangeAllowPerSessionPayment?: (v: boolean) => void;
  requiresCoupon?: boolean;
  onChangeRequiresCoupon?: (v: boolean) => void;
  autoCreateSessions?: boolean;
  onChangeAutoCreateSessions?: (v: boolean) => void;
  autoCreateWeeks?: number;
  onChangeAutoCreateWeeks?: (v: number) => void;
  showAutoCreateOption?: boolean;
}

export const GroupScheduleEditor: React.FC<GroupScheduleEditorProps> = ({
  slots,
  onChangeSlots,
  recurringWeekly,
  onChangeRecurringWeekly,
  price,
  onChangePrice,
  perSessionPrice,
  onChangePerSessionPrice,
  bundleSessionsCount,
  onChangeBundleSessionsCount,
  bundleDurationMonths,
  onChangeBundleDurationMonths,
  allowBundlePayment = true,
  onChangeAllowBundlePayment,
  allowPerSessionPayment = true,
  onChangeAllowPerSessionPayment,
  requiresCoupon,
  onChangeRequiresCoupon,
  autoCreateSessions,
  onChangeAutoCreateSessions,
  autoCreateWeeks = 4,
  onChangeAutoCreateWeeks,
  showAutoCreateOption = false
}) => {
  const handleAddSlot = () => {
    const usedDays = new Set(slots.map((s) => s.day));
    const nextDay = WEEKDAYS_AR.find((w) => !usedDays.has(w.value))?.value || 'السبت';
    const lastSlot = slots[slots.length - 1];
    onChangeSlots([
      ...slots,
      {
        id: `slot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        day: nextDay,
        time: lastSlot?.time || '18:00',
        duration_minutes: lastSlot?.duration_minutes || 60
      }
    ]);
  };

  const handleUpdateSlot = (idx: number, patch: Partial<GroupScheduleSlot>) => {
    const next = slots.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    onChangeSlots(next);
  };

  const handleRemoveSlot = (idx: number) => {
    onChangeSlots(slots.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#16244A] bg-[#050A18] p-3.5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#F4F7FF]">
              <Calendar className="h-4 w-4 text-[#2E7CF6]" />
              <span>جدول مواعيد الحصص (يوم وموعد ومدة كل حصة على حدة)</span>
            </div>
            <p className="mt-0.5 text-[12px] text-[#A8B6D8]">
              حدّد كل حصة في الأسبوع بيومها ووقتها ومدتها المستقلة بالدقائق.
            </p>
          </div>
          <button
            type="button"
            onClick={handleAddSlot}
            className="nb-btn h-8 whitespace-nowrap shrink-0 border-[#2E7CF6]/45 bg-[#2E7CF6]/12 px-2.5 text-[12px] font-bold text-[#2E7CF6]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>إضافة حصة للجدول</span>
          </button>
        </div>

        {slots.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#16244A] bg-[#101423] px-3 py-4 text-center text-[12px] text-[#A8B6D8]">
            لم يتم إضافة مواعيد بعد. اضغط على «إضافة حصة للجدول» لتحديد اليوم والساعة والمدة.
          </div>
        ) : (
          <div className="space-y-2">
            {slots.map((slot, idx) => (
              <div
                key={slot.id || idx}
                className="grid grid-cols-1 items-center gap-2 rounded-lg border border-[#16244A] bg-[#121626] p-2.5 sm:grid-cols-12"
              >
                <div className="sm:col-span-4">
                  <label className="mb-1 block text-[12px] text-[#A8B6D8]">يوم الحصة #{idx + 1}</label>
                  <select
                    className="nb-input h-9 text-[12.5px]"
                    value={slot.day}
                    onChange={(e) => handleUpdateSlot(idx, { day: e.target.value })}
                  >
                    {WEEKDAYS_AR.map((w) => (
                      <option key={w.value} value={w.value}>
                        {w.value}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <label className="mb-1 flex items-center gap-1 text-[12px] text-[#A8B6D8]">
                    <Clock className="h-3 w-3" />
                    <span>موعد البدء</span>
                  </label>
                  <input
                    type="time"
                    dir="ltr"
                    className="nb-input nb-tabular h-9 text-[12.5px]"
                    value={slot.time}
                    onChange={(e) => handleUpdateSlot(idx, { time: e.target.value })}
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="mb-1 block text-[12px] text-[#A8B6D8]">المدة (دقيقة)</label>
                  <input
                    type="number"
                    min={10}
                    max={480}
                    step={5}
                    dir="ltr"
                    className="nb-input nb-tabular h-9 text-[12.5px]"
                    value={slot.duration_minutes}
                    onChange={(e) =>
                      handleUpdateSlot(idx, {
                        duration_minutes: Math.max(10, Math.min(480, Number(e.target.value) || 60))
                      })
                    }
                  />
                </div>

                <div className="flex justify-end sm:col-span-1 sm:pt-5">
                  <button
                    type="button"
                    onClick={() => handleRemoveSlot(idx)}
                    title="حذف الموعد"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#FB7185]/30 bg-[#FB7185]/10 text-[#FB7185] hover:bg-[#FB7185]/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#16244A] pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-[#F4F7FF]">
            <input
              type="checkbox"
              checked={recurringWeekly}
              onChange={(e) => onChangeRecurringWeekly(e.target.checked)}
            />
            <Repeat className="h-3.5 w-3.5 text-[#34D399]" />
            <span>تكرار الجدول أسبوعياً تلقائياً</span>
          </label>

          {showAutoCreateOption && onChangeAutoCreateSessions && slots.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[#C9D6F5]">
                <input
                  type="checkbox"
                  checked={!!autoCreateSessions}
                  onChange={(e) => onChangeAutoCreateSessions(e.target.checked)}
                />
                <span>توليد الحصص المجدولة تلقائياً</span>
              </label>
              {autoCreateSessions && onChangeAutoCreateWeeks && (
                <select
                  className="nb-input h-8 w-auto min-w-[125px] text-[12px]"
                  value={autoCreateWeeks}
                  onChange={(e) => onChangeAutoCreateWeeks(Number(e.target.value) || 4)}
                >
                  <option value={1}>لأسبوع واحد قادم</option>
                  <option value={2}>لأسبوعين قادمين</option>
                  <option value={4}>لـ 4 أسابيع (شهر)</option>
                  <option value={8}>لـ 8 أسابيع</option>
                </select>
              )}
            </div>
          )}
        </div>
      </div>

      {typeof price === 'string' && onChangePrice && onChangeRequiresCoupon && (
        <div className="space-y-3 rounded-xl border border-[#16244A] bg-[#050A18] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#F4F7FF]">
                <Ticket className="h-4 w-4 text-[#FBBF24]" />
                <span>خيارات الدفع والاشتراك للطلاب (الباقة المجمعة / حصة بحصة)</span>
              </div>
              <p className="mt-0.5 text-[12px] text-[#A8B6D8]">
                حدد سعر الباقة كاملة ومدتها بالشهور و/أو عدد حصصها، وسعر الحصة الواحدة. تقدر تفعّل الخيارين مع بعض في نفس المجموعة، ولو مفيش أي سعر فالمجموعة مجانية.
              </p>
            </div>
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-3 py-1.5 text-[12px] font-semibold text-[#FBBF24]">
              <input
                type="checkbox"
                checked={!!requiresCoupon}
                onChange={(e) => onChangeRequiresCoupon(e.target.checked)}
              />
              <span>يتطلب تفعيل كوبون دفع</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="nb-label">عدد حصص الباقة (دفعة واحدة)</label>
              <input
                type="number"
                min={1}
                max={200}
                dir="ltr"
                className="nb-input nb-tabular"
                placeholder="4"
                value={bundleSessionsCount ?? '4'}
                onChange={(e) => onChangeBundleSessionsCount?.(e.target.value)}
              />
            </div>
            <div>
              <label className="nb-label">سعر الباقة كاملة (ج.م)</label>
              <input
                type="number"
                min={0}
                step={1}
                dir="ltr"
                className="nb-input nb-tabular"
                placeholder="0 (مجاني)"
                value={price}
                onChange={(e) => onChangePrice(e.target.value)}
              />
            </div>
            <div>
              <label className="nb-label">مدة الباقة (شهور)</label>
              <input
                type="number"
                min={0}
                max={36}
                dir="ltr"
                className="nb-input nb-tabular"
                placeholder="0 (غير محددة)"
                value={bundleDurationMonths ?? '0'}
                onChange={(e) => onChangeBundleDurationMonths?.(e.target.value)}
              />
            </div>
            <div>
              <label className="nb-label">سعر الحصة الواحدة (حصة بحصة)</label>
              <input
                type="number"
                min={0}
                step={1}
                dir="ltr"
                className="nb-input nb-tabular"
                placeholder="0 (مجاني)"
                value={perSessionPrice ?? '0'}
                onChange={(e) => onChangePerSessionPrice?.(e.target.value)}
              />
            </div>
          </div>

          {Number(price || 0) === 0 && Number(perSessionPrice || 0) === 0 && !requiresCoupon && (
            <div className="rounded-lg border border-[#34D399]/30 bg-[#34D399]/10 px-3 py-2 text-[12px] font-bold text-[#34D399]">
              مفيش أسعار محددة — المجموعة دي مجانية.
            </div>
          )}
          {(onChangeAllowBundlePayment || onChangeAllowPerSessionPayment) && (
            <div className="flex flex-wrap items-center gap-4 border-t border-[#16244A] pt-2.5 text-[12px] text-[#C9D6F5]">
              {onChangeAllowBundlePayment && (
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={allowBundlePayment}
                    onChange={(e) => {
                      const next = e.target.checked;
                      if (!next && !allowPerSessionPayment) return;
                      onChangeAllowBundlePayment(next);
                    }}
                  />
                  <span>تفعيل خيار دفع الباقة ({bundleSessionsCount || 4} حصص مرة واحدة)</span>
                </label>
              )}
              {onChangeAllowPerSessionPayment && (
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={allowPerSessionPayment}
                    onChange={(e) => {
                      const next = e.target.checked;
                      if (!next && !allowBundlePayment) return;
                      onChangeAllowPerSessionPayment(next);
                    }}
                  />
                  <span>تفعيل خيار الدفع حصة بحصة</span>
                </label>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
